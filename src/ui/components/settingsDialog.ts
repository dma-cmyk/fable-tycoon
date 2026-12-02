import { Audio, type VolumeKind } from '../../audio/audio';
import { h, type ModalHost } from '../dom';
import { saveUiSettings, uiSettings, type FxSpeed } from '../settings';
import { tapWord } from '../pointer';
import { applyMotionPreference } from '../motion';
import { notifyFxIntensityChanged } from '../fx/fxIntensity';
import type { FxIntensity } from '../fx/fxTypes';
import type { Session } from '../../net/session-types';
import { exportReports } from '../../net/online-session';
import { fullscreenSupported, isFullscreen, onFullscreenChange, setFullscreen } from '../fullscreen';

const VOLUME_ROWS: { kind: VolumeKind; label: string; icon: string }[] = [
  { kind: 'master', label: 'マスター', icon: '🔊' },
  { kind: 'voice', label: '声', icon: '🗣️' },
  { kind: 'bgm', label: 'BGM', icon: '🎵' },
  { kind: 'sfx', label: '効果音', icon: '✨' },
];

/** Drives the mobile slider's painted track fill (see `.range` in styles/components.css). */
function paintRange(slider: HTMLInputElement, value: number): void {
  slider.style.setProperty('--range-fill', `${Math.max(0, Math.min(100, value))}%`);
}

export function openSettingsDialog(modal: ModalHost, session?: Session | null): void {
  const volumeBlock = h('div', { class: 'settings-block' });
  for (const row of VOLUME_ROWS) {
    const value = Math.round(Audio.getVolume(row.kind) * 100);
    const valueLabel = h('span', { class: 'slider-value', text: `${value}%` });
    const slider = h('input', {
      class: 'range',
      attrs: {
        type: 'range',
        min: '0',
        max: '100',
        step: '5',
        value: String(value),
        'aria-label': `${row.label}の音量`,
      },
      on: {
        input: () => {
          const next = Number(slider.value);
          Audio.setVolume(row.kind, next / 100);
          valueLabel.textContent = `${next}%`;
          paintRange(slider, next);
        },
      },
    });
    // スマホのスライダーは自前のトラックを描く（styles/components.css）。塗り分けの
    // 割合を CSS 変数で渡す。PC のネイティブ表示では単に無視される。
    paintRange(slider, value);
    volumeBlock.append(
      h(
        'div',
        { class: 'slider-row' },
        h('span', { class: 'slider-icon', text: row.icon, attrs: { 'aria-hidden': 'true' } }),
        h('span', { class: 'slider-label', text: row.label }),
        slider,
        valueLabel,
      ),
    );
  }

  const speedSeg = h('div', { class: 'seg', attrs: { role: 'group', 'aria-label': '演出速度' } });
  for (const speed of [1, 2, 4, 8] as const) {
    speedSeg.append(
      h('button', {
        class: 'seg-btn',
        text: `${speed}x`,
        attrs: { type: 'button', 'aria-pressed': String(uiSettings().fxSpeed === speed) },
        on: {
          click: () => {
            saveUiSettings({ fxSpeed: speed as FxSpeed });
            speedSeg.querySelectorAll('button').forEach((btn) => {
              btn.setAttribute('aria-pressed', String(btn.textContent === `${speed}x`));
            });
          },
        },
      }),
    );
  }

  const autoToggle = toggleButton(uiSettings().autoAdvance, (next) => saveUiSettings({ autoAdvance: next }));
  const chatToggle = toggleButton(uiSettings().showChat, (next) => saveUiSettings({ showChat: next }));
  const motionToggle = toggleButton(uiSettings().reducedMotion, (next) => {
    saveUiSettings({ reducedMotion: next });
    applyMotionPreference();
  });

  // The switch mirrors the real state, so Esc or the Android back button flips it too.
  let fullscreenSection: HTMLElement | null = null;
  if (fullscreenSupported()) {
    const fullscreenToggle = toggleButton(isFullscreen(), (next) => void setFullscreen(next));
    const stop = onFullscreenChange((on) => {
      if (!fullscreenToggle.isConnected) {
        stop();
        return;
      }
      fullscreenToggle.setAttribute('aria-pressed', String(on));
    });
    fullscreenSection = h(
      'div',
      { class: 'toggle-row' },
      h(
        'div',
        { class: 'settings-row-text' },
        h('span', { class: 'settings-row-title', text: '全画面表示' }),
        h('span', {
          class: 'settings-row-desc',
          text: `アドレスバーなどを隠して画面いっぱいに表示します。次回も最初の${tapWord()}で全画面に戻ります。PC は F キーでも切り替えられます。`,
        }),
      ),
      fullscreenToggle,
    );
  }

  // テンポ: じっくり shows every CPU action at its own speed, without the automatic 2x catch-up,
  // and holds turn changes / cash a little longer. 一歩ずつ (step) uses the same timings and
  // additionally pauses the local room after each other-seat beat until 次へ. 標準 and さくさく
  // keep their old speed. An online room caps じっくり/一歩ずつ at the room's own tempo and never
  // pauses for one device (see `playbackTempoLevel`).
  const online = session?.mode === 'online';
  const PACING_CHOICES = [
    { value: 'calm', label: 'じっくり', note: 'CPU の手番もゆっくり・自動 2 倍速なし' },
    { value: 'step', label: '一歩ずつ', note: '他の人の行動ごとに止め、「次へ」で確認（一人・みんな）' },
    { value: 'standard', label: '標準', note: '今までどおり' },
    { value: 'brisk', label: 'さくさく', note: 'CPU だけの演出をさらに短く' },
  ] as const;
  const pacingSeg = h('div', { class: 'seg', attrs: { role: 'group', 'aria-label': 'テンポ' } });
  for (const choice of PACING_CHOICES) {
    pacingSeg.append(
      h('button', {
        class: 'seg-btn',
        text: choice.label,
        attrs: {
          type: 'button',
          'aria-pressed': String(uiSettings().pacing === choice.value),
          title: choice.note,
        },
        on: {
          click: () => {
            saveUiSettings({ pacing: choice.value });
            pacingSeg.querySelectorAll('button').forEach((btn) => {
              btn.setAttribute('aria-pressed', String(btn.textContent === choice.label));
            });
          },
        },
      }),
    );
  }

  // 「演出の派手さ」: a client-side presentation dial. OS reduce-motion still wins, and 4x/8x
  // forces the calm tier, so this preference is never a promise the device cannot keep.
  const intensityChoices: readonly { value: FxIntensity; label: string; note: string }[] = [
    { value: 'flashy', label: '派手', note: '紙吹雪・光・カットインまで' },
    { value: 'standard', label: '標準', note: '光を抑え、動きは残す' },
    { value: 'calm', label: '控えめ', note: '判子とフェードだけ' },
  ];
  const currentIntensity = uiSettings().fxIntensity ?? 'flashy';
  const intensitySeg = h('div', { class: 'seg', attrs: { role: 'group', 'aria-label': '演出の派手さ' } });
  for (const choice of intensityChoices) {
    intensitySeg.append(
      h('button', {
        class: 'seg-btn',
        text: choice.label,
        attrs: {
          type: 'button',
          'aria-pressed': String(currentIntensity === choice.value),
          title: choice.note,
        },
        on: {
          click: () => {
            saveUiSettings({ fxIntensity: choice.value });
            notifyFxIntensityChanged();
            intensitySeg.querySelectorAll('button').forEach((btn) => {
              btn.setAttribute('aria-pressed', String(btn.textContent === choice.label));
            });
          },
        },
      }),
    );
  }

  let reportsSection: HTMLElement | null = null;
  if (session && session.mode === 'online') {
    const mySeat = session.mySeats()[0];
    const isHost = mySeat !== undefined && session.lobby()?.seats[mySeat]?.isHost === true;
    const feedback = h('p', { class: 'settings-report-feedback' });
    const exportButton = h('button', {
      class: 'btn btn-ghost',
      text: '📥 通報記録を書き出す',
      attrs: { type: 'button', disabled: !isHost },
      on: {
        click: async () => {
          exportButton.disabled = true;
          feedback.textContent = '書き出しています…';
          try {
            const text = exportReports();
            if (!text || text === '[]') {
              feedback.textContent = '書き出せる通報記録がありません。';
              exportButton.disabled = false;
              return;
            }
            const blob = new Blob([text], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = `reports-${session.roomId}.json`;
            link.click();
            window.setTimeout(() => URL.revokeObjectURL(url), 1000);
            feedback.textContent = '書き出しました。';
          } catch {
            feedback.textContent = '書き出しに失敗しました（ホストのみ）。';
            exportButton.disabled = !isHost;
          }
        },
      },
    });
    reportsSection = h(
      'div',
      { class: 'settings-reports' },
      h('div', { class: 'divider' }),
      h('h3', { class: 'settings-heading', text: '通報記録' }),
      h('p', { class: 'settings-note', text: isHost ? 'このルームの通報記録を JSON で保存します。' : '通報記録を書き出せるのはホストだけです。' }),
      h('div', { class: 'settings-reports-row' }, exportButton),
      feedback,
    );
  }

  const body = h(
    'div',
    { class: 'settings-dialog' },
    fullscreenSection ? h('h3', { class: 'settings-heading', text: '画面' }) : null,
    fullscreenSection,
    fullscreenSection ? h('div', { class: 'divider' }) : null,
    h('h3', { class: 'settings-heading', text: '音量' }),
    volumeBlock,
    h('div', { class: 'divider' }),
    h('h3', { class: 'settings-heading', text: '演出' }),
    h(
      'div',
      { class: 'settings-row' },
      h(
        'div',
        { class: 'settings-row-text' },
        h('span', { class: 'settings-row-title', text: '演出速度' }),
        h('span', {
          class: 'settings-row-desc',
          text: 'サイコロ・移動・台詞の速さ。待ちがたまると自動で 2 倍速（じっくりは除く）。',
        }),
      ),
      speedSeg,
    ),
    h(
      'div',
      { class: 'settings-row' },
      h(
        'div',
        { class: 'settings-row-text' },
        h('span', { class: 'settings-row-title', text: 'テンポ' }),
        h('span', {
          class: 'settings-row-desc',
          text: online
            ? '一歩ずつは一人・みんなの対局で使えます。オンラインは部屋のテンポで進み、代わりに「直前の手番」の要約で確認できます。'
            : '他の人の手番をまとまりごとに止め、「次へ」で確認しながら進めます。じっくり・標準・さくさくは今までどおり。',
        }),
      ),
      pacingSeg,
    ),
    h(
      'div',
      { class: 'settings-row' },
      h(
        'div',
        { class: 'settings-row-text' },
        h('span', { class: 'settings-row-title', text: '演出の派手さ' }),
        h('span', {
          class: 'settings-row-desc',
          text: '紙吹雪・光・判子の派手さ。重い端末では自動で軽くなります。',
        }),
      ),
      intensitySeg,
    ),
    h(
      'div',
      { class: 'toggle-row' },
      h(
        'div',
        { class: 'settings-row-text' },
        h('span', { class: 'settings-row-title', text: '台詞の自動送り' }),
        h('span', { class: 'settings-row-desc', text: `オフにすると、${tapWord()}するまで次の演出へ進みません。` }),
      ),
      autoToggle,
    ),
    h(
      'div',
      { class: 'toggle-row' },
      h(
        'div',
        { class: 'settings-row-text' },
        h('span', { class: 'settings-row-title', text: '演出を控えめにする' }),
        h('span', { class: 'settings-row-desc', text: 'キャラクター・通貨・紙吹雪の動きを抑えます。OS の「視差効果を減らす」も尊重します。' }),
      ),
      motionToggle,
    ),
    h('div', { class: 'divider' }),
    h('h3', { class: 'settings-heading', text: 'コミュニケーション' }),
    h(
      'div',
      { class: 'toggle-row' },
      h(
        'div',
        { class: 'settings-row-text' },
        h('span', { class: 'settings-row-title', text: 'チャットを表示' }),
        h('span', { class: 'settings-row-desc', text: '受信したチャットの吹き出しとログを表示します。' }),
      ),
      chatToggle,
    ),
    reportsSection ?? h('span'),
    h('p', {
      class: 'settings-note',
      text: `音声は最初の${tapWord()}で有効になります。設定はこの端末に保存されます。`,
    }),
  );

  modal.open(body, { title: '設定', subtitle: '画面・音・演出・コミュニケーションの表示' });
}

function toggleButton(initial: boolean, onChange: (next: boolean) => void): HTMLButtonElement {
  const btn = h('button', {
    class: 'toggle',
    attrs: { type: 'button', role: 'switch', 'aria-pressed': String(initial) },
    on: {
      click: () => {
        const next = btn.getAttribute('aria-pressed') !== 'true';
        btn.setAttribute('aria-pressed', String(next));
        onChange(next);
      },
    },
  });
  return btn;
}