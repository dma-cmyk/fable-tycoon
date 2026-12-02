import { Audio } from '../audio/audio';
import type { LocalSetup } from '../net/local-session';
import { createLocal, createScenarioLocal, hasLocalSave, localSaveIssue, localSaveNotice, resumeLocal } from '../net/local-session';
import { listSaves, migrateLegacySave, onSaveIssue } from '../net/saveStore';
import {
  createOnlineRoom,
  joinOnlineRoom,
  onlineSaveIssue,
  resumeOnline,
  roomExists,
  transportInfo,
} from '../net/online-session';
import type { Session } from '../net/session-types';
import { h, ModalHost, ToastHost } from './dom';
import { resetHorizontalScroll, watchHorizontalScroll } from './scrollGuard';
import { effectiveFxSpeed, effectiveTempoLevel } from './settings';
import { applyMotionPreference } from './motion';
import { TitleScreen } from './screens/title';
import { SetupScreen } from './screens/setup';
import { OnlineEntryScreen } from './screens/online-entry';
import { LobbyScreen } from './screens/lobby';
import { GameScreen } from './screens/game';
import { openSaveManager, openSavePicker } from './components/saveSlots';
import { openSettingsDialog } from './components/settingsDialog';
import { openHelpDialog } from './components/helpDialog';
import { openCreditsDialog } from './components/creditsDialog';
import { EditorialService } from '../editorial/recorder';
import { masteryRoster } from '../editorial/mastery';
import { finishedEditions } from '../editorial/records';
import { EditorialScreen } from './screens/editorial';
import { setServiceWorkerNotice } from './serviceWorker';
import { installFullscreen } from './fullscreen';
import type { ScreenHandle, SetupMode } from './screens/types';
import type { TransportInfo } from './screens/lobby';

export class App {
  readonly root: HTMLElement;
  readonly modal: ModalHost;
  readonly toasts: ToastHost;
  private readonly screenHost: HTMLElement;
  private screen: ScreenHandle | null = null;
  /** Which screen is showing; used by the browser-back handler (報告 173g). */
  private screenKind: 'title' | 'setup' | 'online-entry' | 'lobby' | 'game' | 'editorial' | 'other' = 'title';
  private session: Session | null = null;
  private lastLocalSetup: LocalSetup | null = null;
  private booted = false;
  /** 編集部（やり込み要素）の記録サービス。対局からは await されない。 */
  readonly editorial: EditorialService;

  constructor(root: HTMLElement) {
    this.root = root;
    this.root.classList.add('app-root');
    this.root.replaceChildren();
    this.screenHost = h('div', { class: 'screen-host' });
    this.modal = new ModalHost();
    this.toasts = new ToastHost();
    this.editorial = new EditorialService((message) => this.toasts.show(message, 'warn', 6000));
    root.append(this.screenHost, this.modal.el, this.toasts.el);
    applyMotionPreference();
    installFullscreen();
    watchHorizontalScroll();
    // Overlays focus their first control; snap back if that focus scrolled the page sideways.
    this.modal.onChange(() => resetHorizontalScroll());
    onSaveIssue((message) => this.toasts.show(message, 'bad', 6000));
    this.installGlobalHandlers();
    // ブラウザの戻る: セットアップ／オンライン入口はタイトルへ戻す（タイトルはそのまま＝
    // 通常のブラウザ動作に任せる）。対局中は game.ts が履歴ガードで受ける（報告 173g）。
    window.addEventListener('popstate', this.onBrowserBack);
  }

  private readonly onBrowserBack = (): void => {
    if (this.screenKind === 'setup' || this.screenKind === 'online-entry' || this.screenKind === 'editorial') {
      this.showTitle();
    }
  };

  /** One history entry per non-title screen so the browser back returns to the previous screen. */
  private pushScreenHistory(kind: string): void {
    try {
      const prev = typeof history.state === 'object' && history.state !== null ? history.state : {};
      history.pushState({ ...prev, fableScreen: kind }, '');
    } catch {
      /* sandboxed documents cannot push state */
    }
  }

  boot(): void {
    if (this.booted) return;
    this.booted = true;
    // The pre-slot save becomes manual slot 「引きつぎ」 before the title decides what to show.
    const migration = migrateLegacySave();
    if (!migration.migrated && migration.error && listSaves().length === 0) {
      this.toasts.show(migration.error.message, 'warn', 7000);
    }
    const params = new URLSearchParams(location.search);
    const inviteroom = params.get('room');
    if (inviteroom) {
      this.showOnlineEntry(normalizeRoomId(inviteroom));
      return;
    }
    try {
      const resumed = resumeOnline();
      if (resumed) {
        this.adoptSession(resumed);
        this.showLobby(resumed);
        return;
      }
      const issue = onlineSaveIssue();
      if (issue) this.toasts.show(issue, 'bad', 6000);
    } catch {
      // no resumable online room; continue to the title
    }
    this.showTitle();
  }

  // ---------------------------------------------------------------- screens

  showTitle(): void {
    this.screenKind = 'title';
    this.closeSession();
    const title = new TitleScreen({
      hasResume: hasLocalSave(),
      onSolo: () => this.showSetup('solo'),
      onHotseat: () => this.showSetup('hotseat'),
      onOnline: () => this.showOnlineEntry(),
      onEditorial: () => this.showEditorial(),
      onResume: () => {
        this.resumeLocalGame();
      },
      onSaves: () => this.openSaveManager(),
      onHelp: () => this.openHelp(),
      onSettings: () => this.openSettings(),
      onCredits: () => this.openCredits(),
    });
    this.showScreen(title);
  }

  goTitle(): void {
    this.showTitle();
  }

  /** タイトル → 編集部（新聞／都市／決算・称号）。 */
  showEditorial(): void {
    this.screenKind = 'editorial';
    this.pushScreenHistory('editorial');
    this.closeSession();
    const screen = new EditorialScreen({
      modal: this.modal,
      toasts: this.toasts,
      service: this.editorial,
      onBack: () => this.showTitle(),
      onScenarioStart: (id) => this.startScenario(id),
    });
    this.showScreen(screen);
  }

  showSetup(mode: SetupMode): void {
    this.screenKind = 'setup';
    this.pushScreenHistory('setup');
    this.closeSession();
    const setup = new SetupScreen({
      mode,
      modal: this.modal,
      onBack: () => this.showTitle(),
      onStart: (config) => this.startLocal(config),
      mastery: () =>
        this.editorial.loadSnapshot().then((snapshot) => {
          const marks = masteryRoster(finishedEditions(snapshot)).map(
            (entry) => [entry.characterId, { level: entry.level, marks: entry.marks }] as const,
          );
          return new Map(marks);
        }),
    });
    this.showScreen(setup);
  }

  showOnlineEntry(initialRoom?: string): void {
    this.screenKind = 'online-entry';
    this.pushScreenHistory('online-entry');
    this.closeSession();
    const entry = new OnlineEntryScreen({
      initialRoom,
      onBack: () => this.showTitle(),
      onCreate: async (name) => {
        const session = await this.createOnline(name);
        if (!session) return false;
        this.adoptSession(session);
        this.showLobby(session);
        return true;
      },
      onJoin: async (roomId, name) => {
        const session = await this.joinOnline(roomId, name);
        if (!session) return false;
        this.adoptSession(session);
        this.showLobby(session);
        return true;
      },
    });
    this.showScreen(entry);
  }

  showLobby(session: Session): void {
    this.adoptSession(session);
    let lobby: LobbyScreen;
    lobby = new LobbyScreen({
      session,
      modal: this.modal,
      toast: this.toasts,
      transportInfo: (): TransportInfo => transportInfo(session),
      onLeave: () => this.showTitle(),
      onGameStart: () => {
        if (this.session === session && this.screen === lobby) this.showGame(session);
      },
    });
    this.screenKind = 'lobby';
    this.showScreen(lobby);
  }

  showGame(session: Session): void {
    this.screenKind = 'game';
    this.adoptSession(session);
    const game = new GameScreen({ app: this, session });
    this.showScreen(game);
    void game.init();
  }

  startLocal(setup: LocalSetup): void {
    try {
      this.closeSession();
      const session = createLocal({
        ...setup,
        editorial: this.editorial.localHook(),
        getSpeed: () => effectiveFxSpeed(),
        getTempoLevel: () => effectiveTempoLevel(),
      });
      this.lastLocalSetup = setup;
      this.session = session;
      this.showGame(session);
    } catch (error) {
      this.toasts.show(error instanceof Error ? error.message : 'ローカル対戦を開始できませんでした', 'bad', 4000);
    }
  }

  /** タイトル → 編集部 → 特別号だけが呼ぶ。通常設定・セーブ・オンラインからは起動しない。 */
  startScenario(id: string): void {
    try {
      this.closeSession();
      const session = createScenarioLocal(id, {
        editorial: this.editorial.localHook(),
        getSpeed: () => effectiveFxSpeed(),
        getTempoLevel: () => effectiveTempoLevel(),
      });
      // 通常戦の再戦設定を上書きしない。特別号の再挑戦は session.scenario から解決する。
      this.lastLocalSetup = null;
      this.session = session;
      this.showGame(session);
    } catch (error) {
      this.toasts.show(error instanceof Error ? error.message : '特別号を開始できませんでした', 'bad', 4000);
    }
  }

  resumeLocalGame(saveId?: string): boolean {
    try {
      const session = resumeLocal({
        saveId,
        editorial: this.editorial.localHook(),
        getSpeed: () => effectiveFxSpeed(),
        getTempoLevel: () => effectiveTempoLevel(),
      });
      if (!session) {
        this.toasts.show(localSaveIssue() ?? '保存されたゲームが見つかりませんでした', 'bad', 6000);
        return false;
      }
      this.session = session;
      this.showGame(session);
      const notice = localSaveNotice();
      if (notice) this.toasts.show(notice, 'info', 7000);
      return true;
    } catch {
      this.toasts.show(localSaveIssue() ?? '保存されたゲームを再開できませんでした', 'bad', 6000);
      return false;
    }
  }

  /** タイトルの「セーブデータ」: load / rename / delete / export / import any slot. */
  openSaveManager(): void {
    const state = { loading: false };
    let changed = false;
    openSaveManager({
      modal: this.modal,
      toasts: this.toasts,
      onLoad: (id) => {
        state.loading = true;
        const ok = this.resumeLocalGame(id);
        if (!ok) state.loading = false;
        return ok;
      },
      onChanged: () => {
        changed = true;
      },
      onClose: () => {
        // The list closed by itself (rename/delete): repaint the title's 「つづきから」 state.
        // A successful load closes every modal from showGame, and must not bounce back to the title.
        if (!state.loading && changed) this.showTitle();
      },
    });
  }

  /** ゲーム中の「セーブ」: write the live game into a manual slot. */
  openSavePicker(session: Session): void {
    if (session.mode !== 'local' || session.scenario || !session.saveToSlot) return;
    openSavePicker({ modal: this.modal, toasts: this.toasts, session });
  }

  rematch(): void {
    const wasLocal = this.session?.mode === 'local';
    const scenario = this.session?.scenario;
    if (wasLocal && scenario) {
      this.startScenario(scenario.id);
      return;
    }
    if (wasLocal && this.lastLocalSetup) {
      this.startLocal(this.lastLocalSetup);
      return;
    }
    if (wasLocal) {
      this.showSetup('solo');
      return;
    }
    this.showOnlineEntry();
  }

  // ---------------------------------------------------------------- online helpers

  private async createOnline(name: string): Promise<Session | null> {
    try {
      return await createOnlineRoom(name);
    } catch (error) {
      this.toasts.show(
        error instanceof Error ? `ルームを作成できませんでした: ${error.message}` : 'ルームを作成できませんでした',
        'bad',
        4200,
      );
      return null;
    }
  }

  private async joinOnline(roomId: string, name: string): Promise<Session | null> {
    try {
      const exists = await roomExists(roomId);
      if (!exists) {
        this.toasts.show('そのルームは見つかりませんでした。あいことばを確認してください。', 'bad', 3600);
        return null;
      }
      return joinOnlineRoom(roomId, name);
    } catch (error) {
      this.toasts.show(
        error instanceof Error ? `参加できませんでした: ${error.message}` : 'ルームに参加できませんでした',
        'bad',
        4200,
      );
      return null;
    }
  }

  // ---------------------------------------------------------------- dialogs

  openSettings(): void {
    openSettingsDialog(this.modal, this.session);
  }

  openHelp(): void {
    openHelpDialog(this.modal);
  }

  openCredits(): void {
    openCreditsDialog(this.modal);
  }

  // ---------------------------------------------------------------- internals

  private showScreen(screen: ScreenHandle): void {
    this.screen?.destroy();
    this.modal.closeAll();
    this.screenHost.replaceChildren(screen.el);
    this.screen = screen;
  }

  private adoptSession(session: Session): void {
    if (this.session && this.session !== session) this.session.close();
    this.session = session;
    // QA seam for the online E2E harness: dev and `build:qa` bundles only. The Pages build drops
    // this block, so the distributed app exposes no handle to the live session.
    if (typeof window !== 'undefined' && __QA_HOOKS__) {
      const debugWindow = window as unknown as { __fableNetDebug?: () => unknown };
      debugWindow.__fableNetDebug = () => this.session?.debugSnapshot?.() ?? null;
    }
  }

  private closeSession(): void {
    if (!this.session) return;
    this.session.close();
    this.session = null;
  }

  private installGlobalHandlers(): void {
    // A service-worker update is announced once, without reloading under a live game.
    setServiceWorkerNotice((text) => this.toasts.show(text, 'info', 6000));
    const unlock = (): void => {
      Audio.unlock();
      document.dispatchEvent(new CustomEvent('fable:audio-unlocked'));
    };
    document.addEventListener('pointerdown', unlock, { once: true, capture: true });
    document.addEventListener('keydown', unlock, { once: true, capture: true });

    const motionMedia = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onMotionMedia = (): void => applyMotionPreference();
    motionMedia.addEventListener?.('change', onMotionMedia);

    this.root.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target.closest('button') : null;
      if (!(target instanceof HTMLButtonElement) || target.disabled) return;
      if (target.dataset.nosound !== undefined) return;
      Audio.sfx('click');
    });

    document.addEventListener(
      'keydown',
      (event) => {
        if (event.key !== 'Escape') return;
        if (this.modal.closeTop()) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
      },
      true,
    );
  }
}

function normalizeRoomId(roomId: string): string {
  return roomId
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '')
    .replace(/-+/g, '-')
    .slice(0, 11);
}