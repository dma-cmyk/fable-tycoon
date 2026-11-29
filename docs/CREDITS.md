# クレジット

## 書体

- 見出し: **Noto Serif JP ExtraBold** — SIL Open Font License 1.1。
  作者: Google Inc.（https://fonts.google.com/noto/specimen/Noto+Serif+JP）。
  ライセンス全文: `public/fonts/OFL-NotoSerifJP.txt`。
  同梱ファイル `public/fonts/noto-serif-jp-800.woff2` は、画面に実際に出る文字だけに
  サブセットした派生ファイル（`tools/subset-fonts.mjs` で再生成）。CSS では
  `font-family: 'Fable Mincho'` のローカル名で参照する（Noto は Reserved Font Name を
  持たないため改名可）。
- 本文・数字: 端末のシステムフォント（Noto Sans JP / Hiragino Kaku Gothic ProN / Yu Gothic）。
  追加ダウンロードなし。


## 音声

音声合成: [VOICEVOX](https://voicevox.hiroshiba.jp/)

本作で使用している VOICEVOX 話者:

- `VOICEVOX:波音リツ`
- `VOICEVOX:WhiteCUL`
- `VOICEVOX:後鬼`
- `VOICEVOX:小夜/SAYO`
- `VOICEVOX:栗田まろん`
- `VOICEVOX:†聖騎士 紅桜†`
- `VOICEVOX:ユーレイちゃん(CV:神崎零)`

話者の選定と利用規約の確認は `docs/voicevox-licensing.md`。ユーレイちゃんの音声は非商用利用の許諾範囲で使用しています。本作を商用利用する場合は、各権利者の規約に従い事前許諾を取得してください。

効果音: `~/.omp/agent/skills/game-production/scripts/audio_gen.py` による手続き生成（第三者の音源素材を含まない）。

## BGM

BGM は Kevin MacLeod (incompetech.com) の楽曲を Creative Commons: By Attribution 4.0 License で使用しています。ゲーム内ループ用にトリミング・クロスフェード・ラウドネス調整（-22 LUFS 付近）を施しています。取得と加工は `tools/fetch-bgm.mjs`。

| BgmName | 曲 |
|---|---|
| `title` | Fluffing a Duck |
| `lobby` | Life of Riley |
| `board_a` | Monkeys Spinning Monkeys |
| `board_b` | Pixel Peeker Polka - faster |
| `board_c` | Carefree |
| `event_news` | Investigations |
| `event_history` | Teller of the Tales |
| `event_fable` | Scheming Weasel (faster version) |
| `event_crisis` | Volatile Reaction |
| `piper` | Sneaky Snitch |
| `yearend` | Local Forecast - Elevator |
| `result` | Wallpaper |
| `realm_heaven` | Angel Share |
| `realm_hell` | Hall of the Mountain King |
| `realm_space` | Space 1990-B |

- "Fluffing a Duck" Kevin MacLeod (incompetech.com) Licensed under Creative Commons: By Attribution 4.0 License http://creativecommons.org/licenses/by/4.0/
  出典: https://incompetech.com/music/royalty-free/index.html?isrc=USUAN1100768
  ダウンロード日: 2026-11-23
- "Life of Riley" Kevin MacLeod (incompetech.com) Licensed under Creative Commons: By Attribution 4.0 License http://creativecommons.org/licenses/by/4.0/
  出典: https://incompetech.com/music/royalty-free/index.html?isrc=USUAN1400054
  ダウンロード日: 2026-11-23
- "Monkeys Spinning Monkeys" Kevin MacLeod (incompetech.com) Licensed under Creative Commons: By Attribution 4.0 License http://creativecommons.org/licenses/by/4.0/
  出典: https://incompetech.com/music/royalty-free/index.html?isrc=USUAN1400011
  ダウンロード日: 2026-11-23
- "Pixel Peeker Polka - faster" Kevin MacLeod (incompetech.com) Licensed under Creative Commons: By Attribution 4.0 License http://creativecommons.org/licenses/by/4.0/
  出典: https://incompetech.com/music/royalty-free/index.html?isrc=USUAN1100833
  ダウンロード日: 2026-11-23
- "Carefree" Kevin MacLeod (incompetech.com) Licensed under Creative Commons: By Attribution 4.0 License http://creativecommons.org/licenses/by/4.0/
  出典: https://incompetech.com/music/royalty-free/index.html?isrc=USUAN1400037
  ダウンロード日: 2026-11-23
- "Investigations" Kevin MacLeod (incompetech.com) Licensed under Creative Commons: By Attribution 4.0 License http://creativecommons.org/licenses/by/4.0/
  出典: https://incompetech.com/music/royalty-free/index.html?isrc=USUAN1100646
  ダウンロード日: 2026-11-23
- "Teller of the Tales" Kevin MacLeod (incompetech.com) Licensed under Creative Commons: By Attribution 4.0 License http://creativecommons.org/licenses/by/4.0/
  出典: https://incompetech.com/music/royalty-free/index.html?isrc=USUAN1400020
  ダウンロード日: 2026-11-23
- "Scheming Weasel (faster version)" Kevin MacLeod (incompetech.com) Licensed under Creative Commons: By Attribution 4.0 License http://creativecommons.org/licenses/by/4.0/
  出典: https://incompetech.com/music/royalty-free/index.html?isrc=USUAN1100085
  ダウンロード日: 2026-11-23
- "Volatile Reaction" Kevin MacLeod (incompetech.com) Licensed under Creative Commons: By Attribution 4.0 License http://creativecommons.org/licenses/by/4.0/
  出典: https://incompetech.com/music/royalty-free/index.html?isrc=USUAN1400039
  ダウンロード日: 2026-11-23
- "Sneaky Snitch" Kevin MacLeod (incompetech.com) Licensed under Creative Commons: By Attribution 4.0 License http://creativecommons.org/licenses/by/4.0/
  出典: https://incompetech.com/music/royalty-free/index.html?isrc=USUAN1100772
  ダウンロード日: 2026-11-23
- "Local Forecast - Elevator" Kevin MacLeod (incompetech.com) Licensed under Creative Commons: By Attribution 4.0 License http://creativecommons.org/licenses/by/4.0/
  出典: https://incompetech.com/music/royalty-free/index.html?isrc=USUAN1300012
  ダウンロード日: 2026-11-23
- "Wallpaper" Kevin MacLeod (incompetech.com) Licensed under Creative Commons: By Attribution 4.0 License http://creativecommons.org/licenses/by/4.0/
  出典: https://incompetech.com/music/royalty-free/index.html?isrc=USUAN1100843
  ダウンロード日: 2026-11-23
- "Angel Share" Kevin MacLeod (incompetech.com) Licensed under Creative Commons: By Attribution 4.0 License http://creativecommons.org/licenses/by/4.0/
  出典: https://incompetech.com/music/royalty-free/index.html?isrc=USUAN1700021
  ダウンロード日: 2026-11-23
- "Hall of the Mountain King" Kevin MacLeod (incompetech.com) Licensed under Creative Commons: By Attribution 4.0 License http://creativecommons.org/licenses/by/4.0/
  出典: https://incompetech.com/music/royalty-free/index.html?isrc=USUAN1200072
  ダウンロード日: 2026-11-23
- "Space 1990-B" Kevin MacLeod (incompetech.com) Licensed under Creative Commons: By Attribution 4.0 License http://creativecommons.org/licenses/by/4.0/
  出典: https://incompetech.com/music/royalty-free/index.html?isrc=USUAN1200109
  ダウンロード日: 2026-11-23

ライセンス確認: https://incompetech.com/music/royalty-free/licenses/ および https://incompetech.com/music/royalty-free/faq.html （2026-11-23 取得）。

## 地図データ

ワールドマップの地形・水系・国境・ラベルは以下のパブリックドメイン / オープンライセンスのデータを加工して生成しています（`tools/build-map-art.py`）。

- **Natural Earth II shaded relief** `NE2_50M_SR_W`（地形テクスチャの原画）
  出典: https://www.naturalearthdata.com/downloads/50m-raster-data/50m-natural-earth-2/
  ダウンロード: https://naciscdn.org/naturalearth/50m/raster/NE2_50M_SR_W.zip
  ライセンス: Public Domain（Natural Earth）
  取得日: 2026-11-23
- **Natural Earth Vector** 50m: `ne_50m_rivers_lake_centerlines`, `ne_50m_lakes`, `ne_50m_land`, `ne_50m_admin_0_countries` / 10m: `ne_10m_lakes`
  出典: https://github.com/nvkelso/natural-earth-vector
  ライセンス: Public Domain（Natural Earth）
  取得日: 2026-11-23
- **world-atlas** `countries-50m`（国境の共有辺メッシュ。TopoJSON 版 Natural Earth）
  出典: https://github.com/topojson/world-atlas
  ライセンス: ISC
  取得日: 2026-11-23

加工内容: Miller 図法 + ゲーム用デフォルメワープへの再投影、地形のイラスト化（パレット量子化・起伏・手描き風ノイズ）、河川・湖・国境の簡略化と継ぎ目分割、日本語ラベルの配置。生成物は `public/assets/map/` と `src/data/warp.json`。詳細は `docs/MAP-ART.md`。

Natural Earth は「public domain」ですが、出典表示を推奨しています。本プロジェクトではこの節をもって出典表示とします。