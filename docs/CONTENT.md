# CONTENT — データ追加・変更ガイド

このプロジェクトのデータは `src/data/*.json` に置く。型の正本は `src/core/types.ts`、ルールの正本は
`docs/DESIGN.md`。**この2つと `src/core/geo.ts` / `src/net/protocol.ts` は勝手に変えない**。
データを変えたら、必ず生成と検証を通す。

## コマンド

```bash
npm run board      # node tools/build-board.mjs : board.json と land.json を生成
npm run validate   # node tools/validate-data.mjs : 全データを検証（エラーで exit 1）
npm run voice      # node tools/gen-voice.mjs : 台詞の音声を差分生成
npm run typecheck  # tsc --noEmit
npm run test       # vitest
npm run dev        # Vite 開発サーバー
```

`board.json` と `public/assets/map/land.json` は**生成物**。手で編集しない。
都市を追加・変更したら `npm run board` の後に `npm run validate`。

## データファイル

| ファイル | 内容 | 生成 |
|---|---|---|
| `src/data/cities.json` | 340都市と物件 | 手書き |
| `src/data/board.json` | 盤面ノード・辺 | `npm run board` |
| `public/assets/map/land.json` | 投影済み陸地ポリゴン | `npm run board` |
| `src/data/characters.json` | 60キャラクター | 手書き |
| `src/data/npcs.json` | NPC 8人 + narrator | 手書き |
| `src/data/events.json` | ニュース・歴史・寓話イベント | 手書き |
| `src/data/realms.json` | 天国・地獄・宇宙の各8駅と物件 | 手書き |
| `src/data/cards.json` | カード23種の文言・重み・price | 手書き |

---

## 1. 都市を追加する

`src/data/cities.json` は `City[]`。**必ず340件**。追加するなら、同じ数を保つため既存の1件を置き換えるか、
DESIGN 側の都市数合意を更新する。`id` は kebab-case ASCII で一意。異世界の駅は `realms.json` に分ける。

```json
{
  "id": "new-city",
  "nameJa": "新都市",
  "nameKana": "しんとし",
  "nameEn": "New City",
  "country": "JP",
  "countryJa": "日本",
  "region": "east_asia",
  "lat": 35.00,
  "lon": 139.00,
  "tier": 2,
  "port": true,
  "airport": true,
  "landmark": "tokyo_tower",
  "blurb": "一句ブラックユーモアの紹介。",
  "properties": [
    { "id": "new-city-1", "name": "物件名", "industry": "tourism", "price": 120, "yieldPct": 12 }
  ]
}
```

### 都市フィールド

- `nameKana`: `nameJa` のひらがな読み（ふりがな）。**漢字を含む名前では必須**、カタカナだけの名前（ソウル・バンコク等）では
  持たせない。使える文字はひらがな・長音 `ー`・中点 `・`・空白のみ（カタカナ不可）。読みは日本語メディアの標準（NHK 式）に
  合わせる: 北京→`ぺきん`、上海→`しゃんはい`、香港→`ほんこん`、台北→`たいぺい`、釜山→`ぷさん`、済州→`さいしゅう`、
  青島→`ちんたお`、廈門→`あもい`、高雄→`たかお`。異世界の駅（`realms.json`）も同じ規則。
- `region`: `east_asia` `southeast_asia` `south_asia` `middle_east` `europe`
  `russia_central_asia` `africa` `north_america` `central_america` `south_america` `oceania`
- `tier`: 1=世界都市（約35）、2=主要都市、3=地方都市。tier 1 は物件価格帯を高めにする。
- `lat` / `lon`: 実座標。小数2桁まで。`lat` は -56〜80（地図の表示範囲）。
- `port`: 海運の辺を作れる港町か。`airport`: ペガサス便の目的地になれるか。
- `blurb`: 日本語1文。改行なし。表向きかわいく、裏に風刺。
- `properties`: 2〜6件。`id` は `<cityId>-<連番>`。連番は1から。

### 物件の価格・利回り

| 業種 | 価格（億円） | 利回り |
|---|---|---|
| `agri` `food` | 1〜30 | 30〜80% |
| `tourism` `industry` `shipping` `media` | 20〜300 | 8〜25% |
| `finance` `tech` `energy` | 200〜3000 | 2〜10% |

バリデーターは範囲外を warning にする（エラーにはしない）。tier 1 は `finance` / `tech` / `energy` の
高額物件を入れて「金持ちの街」にする。物件名は都市の産業・名物をもじった風刺名にする。

### ランドマーク

`landmark` は次の36種のみ。各1回だけ、指定都市に置く。

| id | 都市 |
|---|---|
| `big_ben` | london |
| `eiffel` | paris |
| `brandenburg` | berlin |
| `colosseum` | rome |
| `kremlin` | moscow |
| `statue_liberty` | new-york |
| `golden_gate` | san-francisco |
| `sugarloaf` | rio-de-janeiro |
| `pyramids` | cairo |
| `taj_mahal` | agra または delhi |
| `tokyo_tower` | tokyo |
| `great_wall` | beijing |
| `angkor_wat` | siem-reap または phnom-penh |
| `machu_picchu` | cusco または lima |
| `chichen_itza` | cancun または mexico-city |
| `table_mountain` | cape-town |
| `harbour_bridge` | sydney |
| `windmill` | amsterdam |
| `osaka_castle` | osaka |
| `acropolis` | athens |
| `cn_tower` | toronto |
| `gyeongbokgung` | seoul |
| `petra` | amman |
| `kilimanjaro` | nairobi または arusha |
| `neuschwanstein` | munich |
| `mt_fuji` | shizuoka |
| `niagara` | niagara-falls または buffalo |
| `iguazu` | foz-do-iguacu |
| `victoria_falls` | livingstone |
| `ha_long_bay` | hanoi または ha-long |
| `cappadocia` | kayseri |
| `prague_castle` | prague |
| `hermitage` | st-petersburg |
| `gateway_arch` | st-louis |
| `baobab` | antananarivo |
| `terracotta` | xian |

### 都市追加の手順

1. `cities.json` を編集（現在372件・id・物件id・landmark を確認）。
2. `npm run board`。
   - world nodes は **2600〜3200** を目標にする（60/75–90 の spacing 制約で下振れする場合は validator が warning を出す）。`components: 1`、`sea squares on land: 0`、
     `rail squares on water: 0` を確認。
   - 新しい都市が孤立していないか、`components` とログを見る。
3. `npm run validate`。エラー0を確認。
4. 可能なら `.tmp/board-preview.png` のようなプレビューで、海路が陸を横切っていないか、空路のマスが他の路線に重なっていないかを目視する。

`build-board.mjs` は **cities.json から都市ノードを生成する**。board.json に古い都市IDが残っていたら、
必ず `npm run board` で作り直す。`validate-data.mjs` は「board に cities.json にない都市」
「cities.json の都市が board にない」をエラーにする。

---

## 2. 盤面生成のルール（`tools/build-board.mjs`）

- 投影は `src/core/geo.ts` と `tools/lib/project.mjs`（Miller + `warp.json` の密度均等化変形）を使う。**数式・warp を変えるときは両方同時に**変える。
- 都市を Delaunay 三角形分割し、日付変更線をまたぐ辺のために ±MAP_W のコピーを入れる。
- 駅グラフは Gabriel グラフを基本に、次数上限（tier1=5、他=4）、第三駅から45 map units 以内を通る辺の禁止、交差禁止で間引く。追加の地域コネクタも同じ条件を満たすときだけ足す（平均次数 ≈2.4〜2.7）。
- 各辺を 0.5° 間隔でサンプリングし、次で分類する:
  - **rail**: ほぼ陸。短い川・海峡は1サンプルまで。`london-paris`（英仏トンネル）、
    `istanbul-belgrade`（ボスポラス）、`copenhagen-stockholm`（エーレスンド）などはホワイトリスト。
  - **sea**: 両端が港で、ほぼ海。内陸の陸地は小さな島だけ。港のアプローチは両端で許容。
  - **air**: 両端が空港の長距離路線。陸・海・他の辺を飛び越えるため交差判定の対象外。
    中間マスは約300 map unitsに1個（最低1個）で、ほかの路線の線分上には置かない。
  - rail/sea/air のどれでもない辺は落とす。長すぎる辺・短すぎる辺・交差する辺・都市を貫通する辺も落とす。
- グラフが分断されたら、港同士の海路や陸路の有効な辺でつなぐ。空路は先に追加して連結成分に含めるが、分断修復で新たに足す辺は rail/sea のみ。
- 主要回廊（日本—韓国、英—仏、大西洋2〜3、太平洋2、インド洋1〜2、オセアニア—東南アジア1〜2）は
  保護され、混雑する海路は予算とハブ次数で間引く。
- 投影後、駅をスケマティックに緩和する（駅同士は原則100 map units、tier1が絡む組は120。真の投影位置へバネで戻し、最大220まで移動。陸上を優先し、港は海岸線から25以内）。
- 各 rail/sea 辺に中間マスを `clamp(round(length / 75) - 1, 1, 9)` 個置く。ただし長さ150未満の辺は
  駅への近接を避けるため中間マスを置かず直接つなぐ。空路は `max(1, round(length / 300))` 個。
  ノード間は最低60 map units。
- 中間マスの6種は 36:17:15:14:4:2 の比（city を除いた6種で正規化し、青40.9% / 赤19.3% / 黄17.0% / news15.9% / shop4.5% / warp2.3% 目安、±3%）。
  shop は都市に隣接するマスを優先し1辺1個まで。warp は都市に隣接させず、地図上に分散させる。news は隣接させない。
- 海の辺の中間マスは必ず水上。陸の辺の中間マスは陸上に寄せる。空路の中間マスは陸水を問わないが、
  ほかの rail/sea/air の線分から20 map units以上離す。
- 異世界（天国・地獄・宇宙）は `realms.json` の8駅から、背景画像の名所に合わせた2〜3重ループ＋分岐＋行き止まり＋近道で約45〜55ノードの小盤面を作る。portal は heaven 1（門の近く）、hell 1（上中央の蜘蛛の糸）、space 2。node.realm を付け、world とは辺でつながない。
- 出力: `src/data/board.json`（`Board`）と `public/assets/map/land.json`
  （`{ w, h, polygons }`、各 ring は `[x0,y0,x1,y1,...]` の平坦配列、0.5単位に丸め、600KB未満）。

---

## 2.5 異世界マップ（天国・地獄・宇宙）

`src/data/realms.json` は `City` 形の駅を realm ごとに8件持つ。`lat`/`lon` は0、`landmark` なし、`realm` は `heaven` / `hell` / `space`、物件は2〜4件。
駅名も `nameKana` を持つ（漢字を含む名前は必須。例: 天国の門→`てんごくのもん`、閻魔税務署→`えんまぜいむしょ`）。

`npm run board` は `realms.json` の駅を `board.json` に `c:<cityId>` で追加し、背景画像の名所に合わせた次の小盤面を作る。

- 外周ループ（8駅）＋内側ループ（4駅を共有）＋3本の行き止まり分岐＋近道ブリッジ。
- 1 realm あたり 45〜55 ノード。マスの id は `r:<realm>:<n>`、駅は `c:<cityId>`。
- portal: heaven 1（門の近く）、hell 1（上中央の蜘蛛の糸、入口から遠い）、space 2。
- 背景は `public/assets/realms/<realm>.webp`（2400×1350）。座標は中央80%に収める。
- world とは辺で接続しない。`GameData.cities` へは `src/data/index.ts` が連結する（Main 管理）。
- 変更後は `npm run board` → `npm run validate`。プレビューで駅が背景の建物に重なっていないか確認。

## 3. キャラクターを追加する

`characters.json` は `Character[]`。DESIGN.md §7 の **60人**が正本。追加・削除は DESIGN と相談する。

```json
{
  "id": "new_char",
  "nameJa": "新キャラ",
  "origin": "出典の物語",
  "originRegion": "日本",
  "role": "trickster",
  "sprite": "assets/chars/new_char.png",
  "color": "#4a90d9",
  "personality": "一言の性格（風刺可）。",
  "perk": "lucky",
  "voice": { "speaker": 50, "speed": 1.0, "pitch": 0, "intonation": 1.0 },
  "lines": {
    "select": "選択時。",
    "turn": "手番開始。",
    "buy": "購入時。",
    "monopoly": "独占時。",
    "goal": "目的地一番乗り。",
    "blue": "青マス。",
    "red": "赤マス。",
    "card": "カード使用。",
    "piper_get": "笛吹きに憑かれた。",
    "piper_hit": "笛吹きの被害。",
    "win": "優勝。",
    "lose": "最下位。"
  }
}
```

- `role`: `hero` `sidekick` `villain` `animal` `monster` `royal` `trickster`
- `perk`: `none` `agri_boost` `tech_boost` `tourism_boost` `finance_boost` `sailor`
  `lucky` `tough` `card_shark` `haggler` `pickpocket` `piper_charm`
- `sprite` は `public/assets/chars/<id>.png` に置く。画像が無いと validate は warning、
  ゲームではフォールバック表示。
- `lines` は12キーすべて非空。**変数を含む台詞は禁止**（事前音声生成のため固定文）。
- 色は `#rrggbb`。既存キャラと被らない程度に。
- 追加後: `npm run voice` → `npm run validate`。

---

## 4. NPC を追加する

`npcs.json` は `NpcDef[]`。id は DESIGN の
`piper1` `piper2` `piper3` `owl_anchor` `tariff_bulldog` `banker_pig` `tech_kid` `midas`
と `narrator` のみ。`nameJa`・`voice` は必須、`sprite` は任意。

```json
{ "id": "owl_anchor", "nameJa": "フクロウキャスター", "sprite": "assets/npcs/owl_anchor.png",
  "voice": { "speaker": 20, "speed": 1.05, "pitch": 0, "intonation": 1.0 } }
```

`narrator` はナレーション用。イベントの話者 `narrator` はこの定義がなくても動くが、
音声を出すなら定義する。追加後 `npm run voice` → `npm run validate`。

---

## 5. イベントを追加する

`events.json` は `GameEventDef[]`。

```json
{
  "id": "new-event",
  "title": "見出し",
  "kind": "news",
  "image": "assets/events/new-event.png",
  "fact": "風刺を含まない事実要約。",
  "sources": [{ "title": "出典", "url": "https://...", "date": "2026" }],
  "satireNote": "どこを誇張・創作したか。",
  "weight": 5,
  "minYear": 1,
  "once": false,
  "lines": [
    { "speaker": "narrator", "text": "導入。" },
    { "speaker": "npc:owl_anchor", "text": "コメント。" }
  ],
  "choices": [
    {
      "label": "乗る！",
      "detail": "効果の説明。",
      "effects": [
        { "op": "industry_mod", "industry": "tech", "mult": 2, "years": 3, "label": "AIブーム" }
      ],
      "reply": [{ "speaker": "narrator", "text": "結果。" }],
      "cpuWeight": 1
    }
  ]
}
```

- `kind`: `news`（現実のニュース）/ `history`（歴史的事実）/ `fable`（完全創作）。
- `news` / `history` は `fact` と `sources`（1件以上）が必須。`fable` は不要。
- `satireNote` は全イベント必須。ゲーム内「元ネタ」で表示される。
- `lines` は必須。`choices` があれば選択後に `reply`、無ければ `effects` を即適用。
- **イベント本編はフルボイス**。見出し・事実・選んだ選択肢・結果の固定文は
  `src/core/eventSpeech.ts` が唯一の出典で、`fact` を持つイベントは `FACT_SPEECH` に
  読み上げ版（1〜2 文・英字と数字なし）を必ず書く（読み込み時に `factSpeech` として付く）。
  本文（画面の長い `fact`）は元ネタ表示のまま。`satireNote` と出典は読まない。
- 話者は `narrator` / `npc:<id>` / `char:<id>` のみ。**`self` はイベントで禁止**
  （手番キャラの反応は `Fx say` + `lineKey` で行う）。
- `char:`・`npc:` は実在する id のみ。`card` 効果の card id も実在する14種のみ。
- `weight` > 0、`minYear` は1〜10、`once` は boolean。

### Effect の op

| op | 必須フィールド | 意味 |
|---|---|---|
| `cash` | `who`, `amount`, `scale?` | 億円の増減（yearScale 適用） |
| `cash_pct` | `who`, `pct` | 所持金の%増減 |
| `per_property` | `who`, `industry` または `any`, `perProperty`, `scale?` | 物件1件あたりの増減 |
| `industry_mod` | `industry`, `mult`, `years`, `label` | 業種の収益倍率（年数） |
| `price_mod` | `industry`, `mult` | 業種の購入価格を恒久変更 |
| `sell` | `who`, `industry` または `any`, `count`, `priceMult` | 強制売却 |
| `card` | `who`, `card`, `count?` | カード付与 |
| `move` | `who`, `to` | `destination_near` / `random_city` / `nearest_port` / cityId |
| `skip` | `who`, `turns` | 休み |
| `piper` | `to` | 取り立て屋を押し付ける |
| `realm` | `who`, `realm` | 天国・地獄・宇宙へ飛ばす（`world` で地上へ） |
| `city_mod` | `city`, `mult`, `years`, `label`, `kind` | 都市単位の物件価格・収益倍率（地図にバッジが出る） |
| `gamble` | `chance`, `win`, `lose` | 確率分岐（入れ子可） |

`who`: `self` `all` `others` `richest` `poorest` `random_other`。
**`target` はキャラクター固有技専用**で、イベントでは使えない（バリデーターがエラーにする）。
`industry`: `agri` `food` `tourism` `industry` `tech` `finance` `energy` `shipping` `media`。
追加後: `npm run validate` → `npm run voice`。

### 都市イベント（`city_mod`）

イベントの効果を「地図の上の街」に落とすための op。`mult < 1` は災害・封鎖、`> 1` はバブル・好況。

```json
{ "op": "city_mod", "city": "shenzhen", "mult": 1.6, "years": 2, "label": "AIバブル", "kind": "bubble" }
```

- `city`: 実在の cityId、または次の決め方。
  - `here` = 手番プレイヤーの現在地（都市にいなければ最寄りの都市）
  - `destination` = 現在の目的地
  - `random` = 地上のランダムな都市（state の乱数だけを使う）
  - `richest_best` = 首位が最も多く物件を持つ都市
  - `self_best` = 手番プレイヤーが最も多く物件を持つ都市
- `kind`: `bubble`（泡と金のオーラ）`boom`（緑のきらめき）`damage`（暗いベールとひび）`blockade`（青い破線の結界）。
- `mult` は **0.3〜3.0 にクランプ**して積み上げる（複数は乗算）。同じ都市・同じ `label` を重ねると倍率が掛かり、年数は長い方を残す。
- 効果はその都市の **物件の現在価格（資産価値・購入価格・売却価格）と決算収益**に掛かる。年は決算で1つ減り、0 で消える（消えるときにトーストが出る）。
- **`choices[].detail` は効果と完全一致させる**。文言は `src/ui/eventEffects.ts` の `describeEffect` の出力をそのまま含めること
  （`都市名のバブル（物件価格・収益 ×1.60、2年）`）。テストが同期を検証する。
- 地図ではバッジ（📈/✨/💥/🚧 + 実効倍率）とオーラが出る。都市のツールチップには残り年数が並ぶ。

### `finalYear`（最終年イベント）

`"finalYear": true` を付けたイベントは、最終年だけ抽選される。判定は `src/core/showdown.ts` の
`isFinalYearActive`（3年以上のゲームは最終年、1年制は1〜3月の「最終盤」）。最終年は重みが3倍になり、
最終月（3月）はそのゲームで初出のイベントがさらに2倍になる。首位狙い撃ち・最下位救済・逆転の道具に使う。

### イベントの再登場

`state.recentEvents` に抽選履歴（古い順）を残し、**直近12件に出たイベントは抽選から外す**
（候補が尽きたら全候補に戻す）。乱数を引く回数は変えないので、シード固定の再現性は保たれる。

### イベント画像の追加手順

一枚絵は `public/assets/events/<eventId>.webp`（800×450、16:9、webp quality 82）に置き、
`events.json` の `image` に `assets/events/<eventId>.webp` を書く。画像はパネル上部に帯状に出るので、
**重要な人物と物は画面の上 2/3** に置く（下 1/3 は選択肢に隠れることがある）。

1. **マニフェスト** `tools/art/event_art.json` に 1 行足す。

   ```json
   { "eventId": "my-event", "priority": 4, "style": "chibi",
     "prompt": "何がどうなっている絵か。日本語で具体的に。",
     "refs": ["public/assets/chars/alice.webp"],
     "sheet": null, "slot": 0, "status": "pending",
     "output": "public/assets/events/my-event.webp" }
   ```

   - `priority`: 1=最終年、2=`city_mod`、3=月替わり・季節、4=その他の news/history、5=異世界、6=寓話。
   - `style`: `chibi`（ゲームの絵柄）または `photoreal`（突然の実写風パロディ。全体の 10〜15%）。
   - `prompt`: 文字・ロゴ・実在の人物を描かせない。風刺の対象は制度・権力。
   - `refs`: 絵柄とキャラクターの参照画像（`public/assets/chars/*.webp` など）。
   - `sheet` は自動採番。手で書かない。

2. **シート計画**: `python3 tools/art/event_art.py sheets`
   同じ style の 4 行を 1 枚の 2×2 シート（`art/event_jobs.json`）にまとめる。
   既存の割り当ては崩さないので、失敗したシートは同じ 4 枚で再試行できる。

3. **生成**: `python3 tools/art/run_events.py`（Codex → agy の順に自動で切り替える）。
   - Codex: `python3 tools/art/gen_codex.py --jobs art/event_jobs.json [sheet_id ...]`
     4 枚まとめて 1 リクエスト。`usage limit` を検出したら即座に止まる。
   - agy: `python3 tools/art/gen_agy.py [priority ...]` 1 枚ずつ。
   - どちらも出力済みの行はスキップする。`art/log.jsonl` に記録が残る。
   - クォータ切れは正常終了。残りはマニフェストの `status: "pending"` に残るので、
     回復後に同じコマンドを流せば続きから再開する。

4. **切り出し**: `python3 tools/art/event_art.py cut`
   2×2 シートはガター（白い帯）を検出して 4 分割し、16:9 にセンタークロップ（上寄せ）して
   800×450 webp で保存する。ガターが読めないときは等分四分割にフォールバックする。
   agy の 1 枚絵も同じ経路でリサイズする。

5. **反映**: `python3 tools/art/event_art.py apply`
   `events.json` の `image` を書き、`src/ui/assetManifest.ts` の `EVENT_IMAGE_IDS` を更新する。

6. **検証**: `npm run validate`
   - `image` のパスが実在すること（エラー）
   - 画像が 16:9 であること（±3.5%、エラー）／800×450 でない場合は warning

7. **目視**: `python3 tools/art/event_art.py contact` で
   `.tmp/fun/eventart/contact.jpg`（1000px 幅以下）にコンタクトシートを出す。
   文字が写った・キャラクターが違う・グロい・実在ロゴがある、は失敗。
   直すときは `eventId` を `<id>_v2`、`target` を元の `<id>` にした行を足す（`sheet` は自動採番）。
   生成物は元イベントの画像パスへ切り出され、`events.json` の `image` は変わらない。
   元の `_v2` でない行はそのまま残るので、気に入らなければ `_v2` 行を消して切り直せばよい。

8. **色調**: 紙の UI に合わせる色調補正は `tools/art/harmonize.py` が唯一の定義
   （暖かい白点・青の抑制・クリームのハイライト・インクのコントラスト・紙の粒子）。
   - 補正は `art/source/` の原本からのみ行う。**既存ファイルを新しい絵で差し替えたら、
     `art/source/<set>/<id>.webp` を消してから** 補正を流す（消さないと旧原本から再生成されて差し替えが戻る）。
   - 生成時点で紙色に合わせてある絵は `tools/art/harmonize_skip.txt` に id を足して対象外にする。
   - 実行: `python3 tools/art/harmonize.py --stage all [--only events]`。再実行しても出力は同一バイト。
     確認は `--verify`、接触シートは `--sheets`。

### 関連動画（`video`）

`events.json` のイベントに任意で付ける。**今はデータに使っていないが、仕組みは動く**。

```json
"video": { "youtubeId": "dQw4w9WgXcQ", "start": 42, "title": "関連動画の説明" }
```

- `youtubeId` は 11 文字、`start` は非負の秒（省略可）、`title` は必須。
- ゲーム内では「元ネタ」を開くと「▶ 関連動画」が出る。**クリックするまで iframe は作らない**
  （`youtube-nocookie.com` を使い、自動再生もしない）。
- 検証は `tools/validate-data.mjs` の events 節（id の形式・start・title）。

---

## 6. カード

`cards.json` は `CardDef[]`。id は DESIGN §2.5 の23種のみ:

`express2` `express3` `pegasus` `carpet` `rocket` `tariff` `subsidy` `bailout` `stop`
`takeover` `piper_pass` `golden_egg` `insider` `shield` `underdog`
`red_hood_insurance` `mirror_objection` `pumpkin_relief` `straw_liquidation`
`wolf_monopoly_levy` `dwarf_branch_tour` `rabbit_deadline` `piper_settlement`

```json
{ "id": "express2", "name": "急行ゴブリン便", "desc": "サイコロを2個振る。",
  "kind": "move", "weight": 12, "needsTarget": "player" }
```

- `kind`: `move` `money` `attack` `defense` `special`
- `price`: 正の数（億円）。カード売り場の価格。
- `needsTarget`: `player` / `city` / `airport` / `property`（任意）
- 新しい id を足してもエンジンは動かない。**カード追加はエンジン実装とセット**。
- 文言・重み・対象だけを変えるなら `cards.json` のみでよい。

---

## 7. 音声

`npm run voice` は VOICEVOX で台詞を生成し、`public/assets/voice/<hash>.mp3` と
`manifest.json` を作る。キーは `fnv1a(voiceKey + "\n" + text)`。

- 対象: characters の `lines`、events の `lines` / `choices[].reply`、npcs の台詞、
  ナレーター定型文。都市を追加すると、その都市名を含むナレーターの到着・目的地・一番乗りの
  3台詞（`src/audio/narration.ts` の `arrive` / `destination` / `goal`）も生成対象になる。
- **台詞は固定文**。変数・プレイヤー名・数値を混ぜない（事前生成が壊れる）。
- 生成済みはスキップされる。文言を変えると新しいキーになる。
- 声の利用規約は `docs/voicevox-licensing.md`。政治的利用を禁じる話者は使わない。
- 生成後はゲーム内で字幕と音声の両方を確認する。

---

## 8. 検証（`tools/validate-data.mjs`）

```bash
npm run validate
```

- ファイルが無い → **warning**。
- 内容が不正 → **error**。1件でもあれば exit 1。
- 主なチェック:
  - cities: 372件、id一意、物件idの接頭辞と連番、landmarkの許可リストと都市、地域の網羅、
    Africa 30前後 / 南米18前後 / オセアニア10前後、座標2桁、業種・価格・利回り。
    `nameKana`: 漢字を含む `nameJa` では必須、含まない名前では禁止、ひらがな・`ー`・`・`・空白のみ。
  - realms: 各realm 8駅、id一意、物件2〜4、lat/lon=0、landmarkなし。`nameKana` は cities と同じ規則。
  - board: ノードid一意、cityIdが cities∪realms に存在、全都市にノード、座標範囲（world 8192×3817 / realm 2400×1350）と0.1丸め、
    辺の両端存在、重複辺なし、world と各 realm がそれぞれ連結、news隣接なし、world ノード数（2600〜3200 目標は warning）、square mix は6種比の正規化 ±3%。
    air 辺の都市端は airport=true の都市のみ、air マスは air 辺だけにつながり、他の路線の線分上にないこと。square が絡むノード間60未満はエラー、駅–駅のみ警告。
  - characters: 60 id、13 LineKey、voice、perk、role、spriteパス。
  - npcs: 許可id、voice。
  - events: kind/fact/sources、speaker（self禁止）、char/npc参照、Effectのopとフィールド（realm・city_mod 含む）、
    card参照、industry、choices/effects、realms/months/monthly、finalYear（boolean）、
    city_mod の city（都市id or 決め方キーワード）・mult・years・label・kind、who: 'target' の禁止。
  - cards: 14 id、kind、weight、price。
  - emotes: id、category、anim、targeted、cooldown、lines/hitLines の参照。
  - land.json: 形式、偶数長リング、閉路、seamジャンプなし、600KB未満。
- 他担当のアセット未生成などは warning で通る。エラーは自分のファイルなら直す。

---

## 9. 文章・風刺のルール

- ゲーム内テキストは日本語。表向きはかわいい童話、裏に政治・金融・歴史のブラック風刺。
- **実在の存命人物を名指し・似顔絵で出さない**。役割の戯画（関税おじさん等）にする。
- 民族・宗教へのヘイトは禁止。風刺するのは制度・金・政策・バブル。
- news/history は `fact` と `sources` を付け、`satireNote` で誇張を明示する。
- 都市の blurb は1文。物件名は地域の名物・産業をもじる。
- 下ネタより「制度のズルさ」を笑う。子供も読める語彙で。

---

## 10. 変更前チェックリスト

1. 正本（types.ts / geo.ts / DESIGN.md / protocol.ts）を勝手に変えていない。
2. id は一意、物件idは `<cityId>-<n>`、landmark は表の都市のみ。
3. `npm run board` が成功し、world nodes が目標範囲（または spacing 制約の warning を理解）、`components: 1`、
   `sea squares on land: 0`、`rail squares on water: 0`。空路が空港だけを結び、air マスが他の路線に重なっていない。
4. `npm run validate` が exit 0（warning は内容を確認）。
5. 海路が大陸を横切っていない、鉄路が外洋を横切っていない、空路が空港間の長距離線になっている（プレビュー目視）。
6. 台詞を変えたら `npm run voice`。固定文か確認。
7. 実在人物・ヘイト・出典なしニュースがない。