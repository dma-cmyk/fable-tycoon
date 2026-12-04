// イベント本編のナレーション（2026-11-28 フルボイス化）。
//
// 画面上の title / fact / 選択肢 / 結果は、そのままでは読み上げに向かない
// （長い・英字や数字を含む・効果の説明は耳で追えない）。ここに「耳で追える 1〜2 文」の
// 読み上げ版だけを持ち、画面の字幕と音声が同じ文字列になるようにする。
//
// このファイルは純粋なデータと純粋関数だけを置く。`tools/gen-voice.mjs` が Node から直接
// import して音声の登録漏れを検出するため、実行時 import（他モジュールへの依存）を置かない。
// 数値は漢数字で書き、英字は使わない（VOICEVOX が読み上げられる文字だけにする）。

import type { Effect, Fx, GameEventDef } from './types';

/** 賭けの結果トースト。applyEffect と eventResultSpeech が同じ文字列を使う（ずれ防止）。 */
export const GAMBLE_WIN_TOAST = '賭けに勝った！';
export const GAMBLE_LOSE_TOAST = '賭けに負けた……';

/** 画面のラベルを読み上げ用に言い換える（英字を含むラベルだけ）。 */
const CHOICE_LABEL_SPEECH: Record<string, string> = {
  'BTCでピザを買う': 'ビットコインでピザを買う',
  'BTCを保管する': 'ビットコインを保管する',
  'AIスーツを買う': 'エーアイのスーツを買う',
  'AAAを買う': '最上級の格付けを買う',
  'IT物件を利益確定売り': 'アイティー物件を利益確定売り',
};

/** 見出しの読み上げ。英字・数字を含むタイトルだけ上書きする。 */
const TITLE_SPEECH: Record<string, string> = {
  'ai-bubble-again': 'エーアイ投資熱、収益なき時価総額が先行',
  'crash-1929': 'ニューヨーク株が記録的急落、一時的調整論に疑問符',
  'bitcoin-pizza': '暗号資産で初の決済、ピザ二枚に一万ビットコイン',
  'zimbabwe-hyperinflation': '百兆ドル紙幣が登場、運賃支払いに不足',
  'coffee-price-jolt': 'コーヒー豆相場が五十年ぶり高値、気候不順直撃',
  'olive-oil-liquid-gold': '地中海干ばつで油価格が三倍、食卓に値上げ波',
  'gold-4000-breakout': '金先物が四千ドル突破、中銀買いが相場牽引',
  'labubu-blind-box-craze': '中身非公開の玩具が世界流行、落札額十五万ドル',
  'crowdstrike-global-outage': '更新不具合で八百五十万台停止、世界の空港混乱',
  'china-ev-price-war': 'イーブイ値下げ競争が激化、車両価格は二割近く下落',
  'oil-shock-1973': '中東産油国が輸出削減、原油価格が約四倍へ',
  'plaza-accord-1985': '主要五か国がドル高是正で合意、為替急変へ',
  'space-sinbad-seventh-launch': '七度目の軌道投入を実施、過去六機は爆発',
  'season-chunyun': '春節の大型帰省が始動、延べ九十億人回が移動',
  'season-hajj-pilgrimage': '大巡礼に百八十三万人集結、宿泊相場が急伸',
  'season-oktoberfest': 'ドイツビール祭に六百七十万人、飲食売上堅調',
  'season-christmas-market': '冬期屋外市場が開設、来場一億七千万回',
  'season-super-bowl-ads': '米決勝中継の広告枠高騰、三十秒で八百万ドル',
  'season-songkran': 'タイ水掛け祭で観光収入二百六十五億バーツ超',
  'season-tomatina': 'スペインのトマト祭、百二十トン消費',
  'season-singles-day': '十一月十一日の大型イーシー商戦、巨額取引が集中',
  'city-tech-layoffs': 'アイティー集積地で人員削減が加速、空室率が上昇',
  'klondike-gold-rush-1896': '北米極寒地で金発見、一年分の食料携行を義務化',
  'iceland-bank-collapse-2008': '経済規模十倍の銀行群が破綻、資本規制導入',
  'copper-ai-record-2024': '銅先物が最高値更新、エーアイ電源と送電網需要増',
  'egypt-ras-el-hekma-deal': '地中海開発で三百五十億ドル協定、変動相場へ',
  'turkey-rate-hike-50pct': '中銀が政策金利五十パーセントへ引上げ、物価抑制図る',
  'australia-rental-squeeze': '豪州の賃貸空室率一パーセント前後へ低下、家賃高騰',
  'indonesia-nickel-glut': 'インドネシアのニッケル生産六割、供給過剰',
  'india-upi-cashless-surge': 'インドの即時決済が小売八割、小銭離れ加速',
  'ai-datacenter-power-crunch': 'エーアイデータセンター電力消費倍増へ、送電網逼迫',
  'hollywood-ai-dual-strike': '米脚本家・俳優が同時スト、エーアイ複製権が争点',
  'climate-15c-insurance-shock': '平均気温一点五度超え常態化、災害保険料が高騰',
  'heaven-cloud-karma-credit': '天国の善行ポイント規約改定、交換率一割へ',
};

/**
 * fact を持つイベントの読み上げ版（事実だけで、風刺は言わない）。
 * 画面の fact は 1〜2 文へ要約し、数値は漢数字で読める形にしたもの。
 */
const FACT_SPEECH: Record<string, string> = {
  'ai-bubble-again': '二千二十五年、半導体や人工知能の株が急騰し、市場全体が大きくふくらみました。',
  'ever-given-stuck': '二千二十一年三月、全長四百メートルのコンテナ船がスエズ運河で座礁し、運河が六日間閉鎖されました。',
  'meme-stock-squeeze': '二千二十一年一月、個人投資家の買いが空売り筋の買い戻しを誘い、米国のゲーム販売店の株が一時、月初の約三十倍に上がりました。',
  'crypto-exchange-collapse': '二千二十二年十一月、大手の暗号資産取引所が経営破綻し、顧客資産に約八十億ドルの穴が開き、百万人超に影響しました。',
  'bank-run-2023': '二千二十三年三月、米国の地方銀行が取り付け騒ぎで破綻し、一日で約四百二十億ドルが引き出されました。',
  'tariff-war': '米中は二千十八年から関税の応酬を続け、二千二十五年には米国が六十以上の国と地域へ大規模な追加関税を発動しました。',
  'inflation-surge': '二千二十一年半ばから、供給網の混乱やエネルギー高で、世界各地の物価が数十年ぶりに大きく上がりました。',
  shrinkflation: '価格を据え置いたまま内容量や品質を減らすシュリンクフレーションが、二千二十二年以降の物価高で広がりました。',
  'chip-shortage': '二千二十年から二十三年にかけて半導体が世界的に不足し、自動車や家電など百七十近い産業に影響しました。',
  'egg-price-spike': '二千二十二年、鳥インフルエンザで米国の採卵鶏が大量に失われ、卵の価格は十一月に前年同月比で四十九パーセント上がりました。',
  'negative-rates-end': '二千二十四年三月、日本銀行が八年続いたマイナス金利政策を終え、十七年ぶりの利上げに踏み切りました。',
  'metaverse-collapse': '二千二十年代初頭に注目を集めた仮想空間は利用者が定着せず、二千二十二年から二十三年にかけて関連事業の縮小が相次ぎました。',
  'rare-earth-controls': '二千二十五年十月、中国がレアアースの輸出管理を広げ、世界の分離精製の約九割を握る供給網のリスクが問われました。',
  'rate-hike-bear': '二千二十二年、インフレを抑える急激な利上げで世界の株価が広く下落し、債券市場も大打撃を受けました。',
  'tulip-mania': '十七世紀のオランダでチューリップの球根が投機的に急騰し、千六百三十七年二月に暴落しました。',
  'south-sea-bubble': '千七百十一年に設立された英国の南海会社は、千七百二十年に株価が急騰したあと暴落し、多くの投資家が破産しました。',
  'mississippi-bubble': 'ジョン・ローが千七百十七年に立てたミシシッピ会社は、紙幣と株が急騰したあと千七百二十年に暴落しました。',
  'gold-rush-shovels': '千八百四十八年、カリフォルニアで金が見つかり約三十万人が押し寄せましたが、安定して儲けたのは道具や食料を売る商人でした。',
  'weimar-hyperinflation': '第一次大戦後のドイツでは賠償金の支払いと紙幣の増刷で物価が暴走し、千九百二十三年には紙幣が壁紙や燃料になりました。',
  'crash-1929': '千九百二十九年十月、ニューヨークの株価が大暴落し、十月二十九日には約千六百四十万株が取引されました。',
  'black-monday-1987': '千九百八十七年十月十九日、世界の株が同時に暴落し、米国のダウ平均は一日で約二十二パーセント下げました。',
  'japan-bubble-burst': '日本では千九百八十年代に株と地価が大きくふくらみ、千九百九十年代初頭の崩壊のあと、失われた十年が始まりました。',
  'dotcom-bubble': 'インターネット企業の株が五年間で約六倍に上がり、二千二年までにピークから約八割下落して、ドットコムバブルが崩壊しました。',
  'too-big-to-fail': '二千八年九月、リーマン・ブラザーズの破綻で金融危機が激しくなり、各国が大手金融機関に公的資金を注入しました。',
  'dutch-east-india-company': '千六百二年に設立されたオランダ東インド会社は、市民が出資して株を売買する世界最初期の株式会社とされます。',
  'bitcoin-pizza': '二千十年五月、開発者が一万ビットコインと引き換えにピザ二枚を注文しました。当時の価値は約四十一ドルでした。',
  'price-revolution': '十六世紀後半、スペインが持ち込んだ大量の銀で西欧の物価は約百五十年で六倍になり、価格革命と呼ばれました。',
  'zimbabwe-hyperinflation': 'ジンバブエでは二千八年に物価上昇率が約五千億パーセントに達し、百兆ドル札でもバスの運賃を払えませんでした。',
  'season-black-friday': '米国では感謝祭の翌金曜日をブラックフライデーと呼び、小売店が大幅な値引きをして年末商戦が始まります。',
  'season-valentine-chocolate': '二月十四日のバレンタインデーはチョコレートを贈る習慣が広がり、百貨店や製菓会社の大切な商戦になっています。',
  'season-hanami': '日本では三月下旬から五月上旬に桜が咲き、花見の行楽で街がにぎわいます。開花予想は民間の気象事業者が出しています。',
  'season-heatwave': '夏の猛暑日が増えると冷房の需要で電力が逼迫し、電力会社が需給の調整や節電のお願いをすることがあります。',
  'world-space-lottery': '民間事業者による宇宙旅行が商業化されつつあり、旅行者は地球の眺めや無重力を目的にしています。',
  'world-space-debris-business': '地球の軌道には使用済みの衛星やロケットの部品が多数漂い、運用中の宇宙機への衝突リスクになっています。',
  'space-moon-land': '月の土地を売る業者はいますが、千九百六十七年の宇宙条約が国家による天体の領有を禁じており、所有権は認められていません。',
  'space-mars-reservation': 'オランダの民間団体が二千十二年発表した火星への片道移住計画は資金不足で頓挫し、二千十九年に破産しました。',
  'space-debris': '地球の軌道の宇宙ゴミは衛星や宇宙ステーションへの衝突リスクとなり、民間企業による除去技術の実証も進んでいます。',
  'red-sea-reroute': '二千二十三年十一月から商船への攻撃で海運各社が喜望峰回りに切り替え、スエズを通るコンテナ船のトン数は八割以上減りました。',
  'panama-canal-drought': 'エルニーニョによる少雨でパナマ運河の湖の水位が下がり、二千二十三年十月から一日あたりの通航枠が段階的に減らされました。',
  'cocoa-record-rally': '西アフリカの天候不順でココアが六十年ぶりの供給不足となり、ニューヨークの先物は一トンあたり約一万二千ドルと史上最高値を付けました。',
  'coffee-price-jolt': 'ブラジルの干ばつとベトナムの減産でアラビカコーヒーの先物が二千二十四年に約七割上がり、五十年ぶりの高値になりました。',
  'olive-oil-liquid-gold': '地中海の干ばつでオリーブの収穫が落ち、スペインのオリーブオイルは二千二十四年一月に一トンあたり約九千ユーロまで上がりました。',
  'japan-rice-shock': '二千二十四年、日本の米が品薄になり、農林水産省は二千二十五年二月に備蓄米二十一万トンの放出を決めました。',
  'glp1-boom-denmark': 'デンマークの製薬大手が肥満症の薬で急成長し、二千二十五年の同国の経済成長を医薬品産業が押し上げました。',
  'gold-4000-breakout': '金の先物は二千二十五年十月に初めて一オンス四千ドルを超え、中央銀行の購入が価格を支えました。',
  'labubu-blind-box-craze': '中国の玩具大手が売る中身の見えないブラインドボックスのぬいぐるみが世界で流行し、二千二十四年の売上は前年の約二倍になりました。',
  'venice-daytripper-fee': 'ベネチアは二千二十四年、日帰り観光客に入市料を課す世界初の都市になり、二千二十五年は対象を五十四日に広げました。',
  'crowdstrike-global-outage': '二千二十四年七月、セキュリティ更新の不具合で世界の約八百五十万台の端末が起動不能になり、航空便や病院に障害が出ました。',
  'china-ev-price-war': '中国では二千二十三年以降、電気自動車の値下げ競争が続き、平均の車両価格は二年間で約十九パーセント下がりました。',
  'boeing-door-plug-crisis': '二千二十四年一月、米国の航空機が離陸直後に非常口の蓋を失って緊急着陸し、工場のボルトの付け忘れが原因とされました。',
  'song-jiaozi-paper-money': '十一世紀の北宋、四川の成都で鉄銭の代わりに商人が発行した約束手形が交子と呼ばれ、千二十四年に官の紙幣になりました。',
  'yap-rai-stones': 'ミクロネシアのヤップ島では、動かせない大きな石の円盤が貨幣として扱われ、所有者の移転が口伝で記録されました。',
  'dojima-rice-futures': '大坂の堂島では千七百三十年に公認の米会所が開かれ、米を後日受け渡す先物取引が世界に先駆けて始まりました。',
  'potosi-silver-mountain': '千五百四十五年、現在のボリビアでセロ・リコ銀山が見つかり、ポトシはスペイン帝国最大の銀の供給地になりました。',
  'mansa-musa-cairo-gold': 'マリ帝国の王マンサ・ムーサは千三百二十四年のメッカ巡礼でカイロに金を配り、エジプトの金の価値を揺るがしたと伝わります。',
  'kuwait-souk-al-manakh': 'クウェートの非公式な株式市場は先日付の小切手で膨らみ、千九百八十二年八月の不渡りで崩壊しました。',
  'railway-mania-1846': '千八百四十年代の英国で鉄道株への投機が過熱し、認可された路線の約三分の一は建設されませんでした。',
  'darien-scheme': '千六百九十年代、スコットランド会社がパナマ地峡に築いた植民地は、疫病と補給の失敗で放棄されました。',
  'panic-of-1907': '千九百七年十月、米国で銅会社株の買い占めが失敗して取り付け騒ぎが広がり、モルガンが私財を投じて収束させました。',
  'nixon-shock-1971': '千九百七十一年八月十五日、ニクソン大統領がドルと金の交換を止め、戦後の固定相場制は事実上終わりました。',
  'oil-shock-1973': '千九百七十三年、第四次中東戦争を機に原油の輸出が削られ、価格は約四倍になって先進国をインフレと不況に陥れました。',
  'plaza-accord-1985': '千九百八十五年九月、五か国がプラザ合意でドル高の是正に合意し、ドルは大幅に下落しました。',
  'asian-financial-crisis-1997': '千九百九十七年七月、タイがバーツの固定相場をやめて変動相場制に移り、通貨危機がアジア各地に広がりました。',
  'albanian-pyramid-schemes': '千九百九十年代のアルバニアで超高利回りの投資話が国民の資金を集め、千九百九十七年の破綻で損失は約十二億ドルに達しました。',
  'season-chunyun': '中国では春節の前後四十日間に帰省の移動が集中し、二千二十四年は延べ約九十億人回が見込まれました。',
  'season-ramadan-eid': 'ラマダンはイスラム暦の第九月で約三十日続き、日没後の食事や贈り物に向けて食品や衣料の需要が増えます。',
  'season-hajj-pilgrimage': 'メッカへの巡礼ハッジはイスラム教徒が生涯に一度行うもので、二千二十四年は百八十三万人が訪れました。',
  'season-oktoberfest': 'ミュンヘンのオクトーバーフェストは世界最大級の祭りで、二千二十四年は約六百七十万人が来て、ビールが約七百万杯飲まれました。',
  'season-christmas-market': 'ドイツのクリスマスマーケットは十一月から十二月に開かれ、二千二十四年の来場は延べ約一億七千万回、売上は約四十一億ユーロでした。',
  'season-super-bowl-ads': '米国のスーパーボウルは視聴者の多い中継で、二千二十五年の三十秒広告は平均で約八百万ドルと報じられました。',
  'season-songkran': 'タイの旧正月ソンクラーンは四月十三日から十五日まで水をかけ合う祭りで、二千二十五年の観光収入は二百六十五億バーツを超えました。',
  'season-tomatina': 'スペインのブニョルで八月の最終水曜日に行われるトマティーナは、二千二十五年に約二万二千人が参加し、約百二十トンのトマトが使われました。',
  'season-diwali-gold': 'ヒンドゥー教の祭りディワリでは初日に金を買う習慣があり、二千二十六年のインドの金需要は金額で前年より一割から二割半増えました。',
  'season-singles-day': '中国の十一月十一日は独身の日と呼ばれ、電子商取引の各社が大規模な割引販売を行います。',
  'city-olympics-boom': '千九百六十四年の東京五輪に向けて高速道路や新幹線が整備され、開催都市では地価と消費が大きく伸びました。',
  'city-factory-closure': 'デトロイトは二十世紀後半に自動車工場の閉鎖と人口流出が続き、二千十三年に連邦破産法の適用を申請しました。',
  'city-gold-strike': '千八百九十年代、西オーストラリアで金鉱が相次いで見つかり、パースなどの都市に人口と資本が集まりました。',
  'city-port-strike': '二千二十四年十月、米国の港湾労働者が大規模なストライキを行い、東海岸とメキシコ湾岸の主要港が止まりました。',
  'city-casino-resort': '大阪は二千二十三年、カジノを含む統合型リゾートの計画で国の認定を受け、二千三十年ごろの開業を目指しています。',
  'city-water-crisis': 'メキシコシティは地下水への依存と地盤沈下で水不足が慢性化し、給水制限が繰り返されています。',
  'roman-denarius-debasement': '古代ローマのデナリウス銀貨は、西暦六十四年以降に財政難から銀の含有率が繰り返し下げられ、三世紀後半には数パーセント以下となって物価上昇を招きました。',
  'lydia-first-coins': '紀元前七から六世紀のリュディア王国では、金と銀の合金から最古級の貨幣が作られ、クロイソス王の時代には精錬した純金貨と純銀貨の制度が始まりました。',
  'hanseatic-salt-monopoly': '中世のハンザ同盟は、北ドイツの塩をバルト海へ運び、北欧の魚や毛皮と結んで広域の交易網と特権を築き、時には封鎖で圧力をかけました。',
  'florence-royal-default': '十四世紀のフィレンツェでは、大銀行がイングランド王エドワード三世に巨額の戦費を融資しましたが、返済不履行が重なり千三百四十年代に相次いで破綻しました。',
  'peru-guano-boom': '十九世紀半ばのペルーは、海鳥のフンであるグアノを肥料として輸出し好況となりましたが、将来の収入を見込んだ借金が膨らみ千八百七十六年に債務不履行となりました。',
  'panic-of-1873-depression': '千八百七十三年五月、ウィーンの取引所が暴落して欧州から米国へ危機が広がり、九月にはニューヨーク取引所が十日間閉鎖されて長期の不況が始まりました。',
  'suez-canal-shares-1875': '千八百七十五年、財政難のエジプトがスエズ運河会社の株約四十四パーセントを売りに出し、英国首相は銀行家からの緊急融資で即座に買い取りました。',
  'klondike-gold-rush-1896': '千八百九十六年のクロンダイクの金発見では、約十万人が極寒の地を目指しましたが、一年分の食料携帯の規則などから現地到着は三万人から四万人でした。',
  'brazil-coffee-burning': '世界恐慌でコーヒー価格が落ち込んだ千九百三十年代、ブラジル政府は相場を支えるため余剰豆を買い上げて焼却や投棄を行い、千九百四十四年までに約七千八百万袋を処分しました。',
  'latin-america-debt-crisis-1982': '千九百七十年代に膨らんだ中南米のドル建て債務は、米国の急激な利上げで利払いが急増し、千九百八十二年八月のメキシコの支払い停止表明から地域全体の危機となりました。',
  'india-gold-airlift-1991': '千九百九十一年、外貨危機に陥ったインドの中央銀行は、約四十七トンの金を海外へ空輸して担保に資金を調達し、その後返済して経済自由化へ進みました。',
  'russian-default-1998': '千九百九十八年八月、ロシア政府は短期国債の債務不履行と通貨ルーブルの事実上の切り下げを発表し、国際金融市場と大手ファンドへ衝撃を与えました。',
  'argentina-corralito-2001': '二千一年十二月、アルゼンチン政府は銀行からの現金引き出しを週二百五十ペソに制限するコラリートを実施し、同月末に巨額の債務不履行を宣言しました。',
  'iceland-bank-collapse-2008': '二千八年十月、アイスランドの三大銀行は国の経済規模の約十倍に膨らんだ末に一週間で相次いで破綻し、政府は資本規制と観光立国で再建を図りました。',
  'argentina-peso-shock': '二千二十三年十二月、アルゼンチン政府は経済対策としてペソの公式為替レートを半分以下に切り下げ、同年の物価上昇率は年率二百十一パーセントを超えました。',
  'copper-ai-record-2024': '二千二十四年五月、世界最大の生産国チリの供給懸念に加え、送電網やエーアイ向けデータセンターの需要期待から、銅の先物価格が史上最高値を更新しました。',
  'nigeria-naira-float-2023': '二千二十三年、ナイジェリアはガソリン補助金の廃止と為替相場の変動制移行を進めました。物価高が直撃した一方、外貨準備や財政収支は改善に向かいました。',
  'egypt-ras-el-hekma-deal': '二千二十四年二月、エジプトは地中海沿岸の開発をめぐり三百五十億ドルの投資協定を結び、三月には通貨ポンドの変動相場制移行と国際通貨基金の支援拡大に進みました。',
  'kazakhstan-middle-corridor-uranium': '世界最大のウラン産出国カザフスタンは、ロシアを迂回するカスピ海横断の中間回廊への輸送を広げ、世界銀行も二千二十六年九月に貿易拡大効果を高く評価しました。',
  'turkey-rate-hike-50pct': 'トルコ中央銀行は二千二十四年三月に政策金利を五十パーセントへ引き上げ、消費者物価上昇率は同年五月に約七十五パーセントで頂点に達したあと低下しました。',
  'opec-supply-glut-2025': '主要産油国の枠組みは二千二十五年にかけて減産を段階的に縮小しましたが、需要の鈍化と供給増が重なり、同年末の原油価格は二千二十年以来最大の年間下落となりました。',
  'australia-rental-squeeze': '二千二十三年から二十五年にかけて、オーストラリアでは住宅供給が需要に追いつかず、全国の賃貸空室率が約一パーセントの記録的な低水準となり家賃が高騰しました。',
  'indonesia-nickel-glut': 'インドネシアは精錬投資を集中させて二千二十四年に世界のニッケル生産の約六割を占めましたが、供給過剰で国際価格が大きく下落し他国の鉱山閉鎖が相次ぎました。',
  'india-upi-cashless-surge': 'インドの即時決済基盤ユーピーアイは手数料を低く抑えて急拡大し、二千二十四年度には国内の小売デジタル決済件数の八十一パーセントを占めました。',
  'ai-datacenter-power-crunch': '国際エネルギー機関は二千二十六年十一月の報告で、世界のデータセンターの電力消費が二千三十年までに約二倍へ増え、増加分の四分の三をエーアイが占めると予測しました。',
  'barcelona-short-term-rental-ban': '二千二十四年六月、スペインのバルセロナ市は家賃高騰を抑えるため、認可されている約一万戸の短期観光向け民泊の免許を二千二十八年までに全廃する方針を発表しました。',
  'hollywood-ai-dual-strike': '二千二十三年、米国の脚本家と俳優の組合が六十年余りぶりに同時ストライキを行い、動画配信の報酬と生成エーアイの利用制限をめぐって制作が長期停止しました。',
  'climate-15c-insurance-shock': '欧州の気象機関によると二千二十三年から二十五年の平均気温が産業革命前より一点五度以上高くなり、世界の災害保険損害も六年連続で千億ドルを超えました。',
  'news-cancel-rule-vacated': '米連邦取引委員会は二千二十四年、定期契約を解約しやすくする規則を公表しました。連邦控訴裁判所が手続の不備で取り消し、二千二十六年二月に文面は改正前へ戻りました。',
  'news-unsold-shoes-no-destruction': '欧州連合では二千二十六年七月十九日から、大企業が売れ残りの衣類や履物を廃棄することが原則禁止されました。中規模企業への適用は二千三十年からです。',
  'news-us-upfront-ticket-fees': '米国の規則は二千二十五年五月十二日から、イベントの券や短期宿泊に必須料金を含む総額の表示を求めました。手数料の一律禁止ではありません。',
  'news-right-to-disconnect-au': '豪州では二千二十四年八月と二千二十五年八月の二段階で、勤務時間外の連絡を合理的な範囲で拒む権利が始まりました。連絡の全面禁止ではありません。',
  'news-last-us-circulating-cent': '米国は二千二十五年十一月、流通用の一セント硬貨の製造を終える記念の打刻を行いました。発表時点の製造原価は一枚三・六九セントで、既存の硬貨は使えます。',
  'news-eu-meeting-bundle': '欧州委員会は二千二十五年九月、大手事務ソフト会社が会議ツールの抱き合わせで示した約束を受け入れ、法的拘束力を持たせました。会議なしの版や相互運用の措置が含まれます。',
  'news-uk-director-identity': '英国の法人登記機関は二千二十五年十一月十八日から、新任の取締役などに本人確認を求め始めました。既存の取締役には十二か月の移行期間があります。',
  'news-ai-review-order-reversal': '米連邦取引委員会は二千二十四年、生成エーアイで口コミを作るサービスへの同意命令を承認し、二千二十五年十二月にその命令を取り消しました。偽の口コミ一般を合法にしたわけではありません。',
  'news-jp-app-store-doors': '日本では二千二十五年十二月十八日、スマートフォンの基本ソフトやアプリ流通の競争を促す法律が全面施行されました。対象企業は日本で別のアプリストアを選べる変更を発表しました。',
  'hist-window-tax-bricks': 'イングランドでは千六百九十六年に窓の数への課税が始まり、千八百五十一年まで続きました。負担を軽くするため窓を塞ぐ例もありました。',
  'hist-salad-oil-warehouse-receipts': '千九百六十三年、米国で食用油の在庫を示す倉荷証券を担保にした融資が、実在庫の過大計上が明らかになって行き詰まりました。',
  'hist-sewing-machine-patent-pool': '十九世紀半ばの米国でミシンの部品特許の争いが重なり、千八百五十六年、主要な関係者が特許をまとめて許諾する仕組みを作りました。',
  'hist-mars-orbiter-units': '米国の火星探査機は千九百九十九年九月、到着時に交信を失いました。調査は、地上側の英単位と機体側のメートル単位の取り違えで軌道計算が狂ったと結論づけました。',
  'hist-ideal-x-container': '千九百五十六年四月、改装したタンカーがニューアークから五十八個の貨物箱を積み、ヒューストンへ向かいました。現代のコンテナ輸送の先駆けです。',
  'hist-railroad-standard-time': '北米の鉄道会社は千八百八十三年十一月十八日、地域ごとにばらばらだった時刻の代わりに標準時帯の運用を始めました。米国で連邦法になるのは千九百十八年です。',
  'hist-brazil-real-unit-first': 'ブラジルは千九百九十四年、旧通貨での支払いを続けながら、値札などに価値の基準となる単位ユーアールブイを導入しました。新通貨レアルは同年七月に流通を始めました。',
  'news-overdraft-disapproval': '米国の消費者金融保護局が二千二十四年に決めた当座貸越の規則は、議会が覆す決議を可決し、二千二十五年五月の法律で効力を失いました。',
  'news-noncompete-vacatur': '米連邦取引委員会が二千二十四年に公表した競業制限の禁止規則は、連邦地裁が無効とし、二千二十六年二月十二日の官報に規則集からの削除が掲載されました。',
  'news-common-charger-laptops': '欧州連合では二千二十四年十二月から携帯機器の充電端子が共通化され、ノートパソコンには二千二十六年四月から適用されます。',
  'news-eu-data-consent-or-pay': '欧州委員会は二千二十五年四月、大手交流サイトの同意か料金かの仕組みがデジタル市場法に違反すると認定し、二億ユーロの制裁金を科しました。',
  'news-eu-ad-auction-referee': '欧州委員会は二千二十五年九月、広告取引の技術市場で大手事業者が自社を優遇したと認定し、二十九億五千万ユーロの制裁金を科しました。事業者は不服を申し立てる意向です。',
  'news-spot-bitcoin-wrapper': '米証券取引委員会は二千二十四年一月、現物ビットコインに連動する上場商品の取引所ルール変更を承認しました。ビットコイン自体を支持したわけではありません。',
  'news-us-stablecoin-reserves': '米国は二千二十五年七月、決済用ステーブルコインの発行者を規制する法律を成立させました。額面に見合う準備資産などを求める仕組みです。',
  'news-euro-verify-payee': 'ユーロ圏では二千二十五年十月、即時振込の送金と宛名の照合を提供する義務が決済事業者に加わりました。受け取り義務は同年一月に先行しました。',
  'news-border-carbon-paperwork': '欧州連合の炭素国境調整制度は二千二十六年一月から本格段階に入り、鉄鋼などの輸入者に排出量の申告や証書提出を求めます。証書の販売は二千二十七年二月開始です。',
  'news-phone-repair-score': '欧州連合では二千二十五年六月から、対象のスマートフォンなどに耐久性や修理可能性の新しい要件が適用され、修理しやすさの評価も表示されます。',
  'news-ai-output-label-eu': '欧州連合では二千二十六年八月、人工知能法の透明性の規定が適用され、一定の生成物には機械で識別できる印や明示が求められます。',
  'news-grocery-merger-halted': '二千二十四年十二月、米連邦地裁が大手食品スーパーの合併を止める仮差止めを認め、買われる側の企業は合併契約の解除を通知しました。',
  'news-exchange-twenty-three-hours': '米証券取引委員会は二千二十六年四月、株式の取引時間を週五日、一日二十三時間に延ばす規則変更を承認しました。取引所は同年十二月六日の開始を案内しています。',
  'news-korea-short-selling-reopens': '韓国の金融当局は二千二十五年三月三十一日から国内株式の空売りを全面再開しました。不正な空売りを監視する電子的な仕組みも整えました。',
  'news-brazil-betting-licences': 'ブラジルは二千二十五年一月から、定額配当型の賭け事の全国営業に財務省側の許可を求める制度を本格運用しました。開始時には正式と暫定の許可が公表されました。',
  'news-van-classification-settlement': '米司法省は二千二十四年三月、輸入車の分類や申告価格をめぐる民事上の請求で、あるメーカーと三億六千五百万ドルで和解しました。',
  'news-denmark-letter-exit': 'デンマークでは大手郵便事業者が二千二十五年十二月に最後の手紙を配達し、二千二十六年から小包に集中しました。全国の手紙は別の民間事業者が扱います。',
  'hist-longitude-prize-timekeepers': '英国の千七百十四年の経度法は、海上で経度を正確に求める方法に賞金を用意しました。ある時計職人は船用時計を作り、試験と審査を経て報酬を受け取りました。',
  'hist-penny-post-paid-upfront': '英国では千八百四十年に均一の廉価な郵便料金が導入され、先払いを示すペニー・ブラック切手が発行されました。従来は受取人が支払うことも一般的でした。',
  'hist-buttonwood-commissions': '千七百九十二年五月、ニューヨークの仲買人二十四人が取引のルールと手数料を定める協定に署名しました。これがニューヨーク証券取引所の起点とされています。',
  'hist-first-supermarket-barcode': '米国の小売業界は千九百七十三年に共通の商品コードを採用し、千九百七十四年六月、オハイオ州のスーパーでガムが最初に読み取られました。',
  'hist-nz-inflation-target': 'ニュージーランドでは千九百九十年、財務相と中央銀行総裁が最初の政策目標協定を交わし、千九百九十二年十二月までの物価上昇率を零から二パーセントとしました。',
  'hist-bell-divestiture-dialtone': '米国の電話大手は反トラスト訴訟で千九百八十二年に和解し、千九百八十四年に地域電話事業を七つの地域会社に分離しました。',
  'hist-silver-thursday-margin': '千九百七十九年から八十年にかけて銀の買い進みで価格が急騰しましたが、取引所の規則変更や追加資金の要求が重なり、千九百八十年三月二十七日に急落しました。',
  'hist-sterling-erm-exit': '英国は千九百九十二年九月十六日、ポンドの買い支えの後で欧州為替相場メカニズムへの参加を停止しました。同日の追加利上げは発効しませんでした。',
  'hist-barings-control-failure': '千九百九十五年、英国の老舗銀行がシンガポール拠点の無断取引と隠された損失で破綻しました。調査は職務分離の欠如と経営管理の問題を指摘しました。',
  'hist-orange-county-leverage': '米カリフォルニア州オレンジ郡では資金プールが借入で投資を拡大し、金利上昇で約二十億ドルの損失が生じました。郡は千九百九十四年十二月に破産法第九章の手続を申し立てました。',
  'hist-enron-off-book-room': '米国のエネルギー大手エンロンは会計処理の問題が明るみに出た後、二千一年十二月に破産手続を申し立てました。特別目的事業体を使った取引が見直される契機になりました。',
  'hist-britain-decimal-day': '英国では千九百七十一年二月十五日、ポンドを百ペンスに分ける十進法への移行日を迎えました。それまでは一ポンドが二十シリング、一シリングが十二ペンスでした。',
  'hist-euro-ledgers-before-notes': 'ユーロは千九百九十九年一月に導入され、当初は会計や電子的な決済で使われました。紙幣と硬貨は二千二年一月に十二か国で導入されました。',
  'hist-aol-media-bundle': '米国のネット接続大手とメディア大手の合併には、二千一年一月の完了に先立ち、競合事業者へのケーブル網の開放などの条件が付けられました。',
  'hist-iridium-early-bankruptcy': '低軌道衛星の民間電話サービスは千九百九十八年に始まりましたが、当初の運営会社は千九百九十九年八月に破産法の適用を申請しました。衛星網は別の運営で使われ続けました。',
  'hist-betamax-time-shifting': '米連邦最高裁は千九百八十四年、放送を家庭で録画して後で見る行為は公正利用に当たり得ると判断しました。録画機器の販売だけでは寄与侵害になりません。',
  'hist-japan-jnr-split': '日本では千九百八十七年四月一日、日本国有鉄道が六つの旅客会社と一つの貨物会社などに再編されました。旧国鉄の債務は別の仕組みに引き継がれました。',
  'hist-singapore-road-pricing': 'シンガポールは千九百九十八年、中心部への流入を調整する課金制度を電子式に移行しました。地点や時間帯に応じた料金で混雑を調整しました。',
};

/**
 * 結果の読み上げ（固定文）。数値は画面にだけ出し、声は「何が起きたか」の種類だけを読む。
 * イベントの効果からこの中の 1 文を選ぶ（eventResultSpeech）。
 */
export const EVENT_RESULT_LINES = {
  choicePrompt: 'さあ、どうする？',
  autoApplied: '効果が自動で適用されます。',
  gambleWin: '賭けは成功しました。',
  gambleLose: '賭けは失敗しました。',
  cashGain: 'お金が入りました。',
  cashLoss: 'お金が出ていきました。',
  allGain: '全員にお金が入りました。',
  allPay: '全員がお金を支払いました。',
  otherMoney: 'ほかのだれかの所持金が変わりました。',
  industryUp: '業界全体に追い風が吹きました。',
  industryDown: '業界全体に冷たい風が吹きました。',
  cityUp: '街の景気が上向きました。',
  cityDamage: '街が打撃を受けました。',
  cityBlockade: '街が封鎖されました。',
  sold: '物件が手放されました。',
  piperMoved: '取り立て屋が移りました。',
  skipTurn: '一回休みです。',
  forcedMove: '強制的に移動させられました。',
  cardGain: 'カードを手に入れました。',
  priceUp: '物件の値段が上がりました。',
  priceDown: '物件の値段が下がりました。',
} as const;

/** 半角の ! ? を全角にそろえる（VOICEVOX が読みやすい形にする）。 */
function spokenTitle(title: string): string {
  return title.replace(/[!?]/g, (mark) => (mark === '!' ? '！' : '？'));
}

/** 見出しの頭に置く「種類の紹介」。パネルのリボン／バッジ（KIND_JA）と同じ言葉で読む。 */
const KIND_PREFIX: Record<GameEventDef['kind'], string> = {
  news: '世界ニュース！',
  history: '歴史の真実！',
  fable: '創作寓話！',
};

/**
 * 冒頭でナレーターが読む行: 見出し → 事実の読み上げ。
 * `factSpeech` はデータ読み込み時に付く（src/data/index.ts）。テスト用の少量データでも
 * 同じ関数で動くよう、付いていないときは id の表から引く。
 */
export function eventOpeningSpeech(event: GameEventDef): string[] {
  const title = TITLE_SPEECH[event.id] ?? spokenTitle(event.title);
  const prefix = event.monthly === true ? '月替わりイベント！' : KIND_PREFIX[event.kind];
  const lines = [`${prefix}${title}`];
  const fact = event.factSpeech ?? FACT_SPEECH[event.id];
  if (fact) lines.push(fact);
  return lines;
}

/**
 * データ読み込み時に fact の読み上げ文を付ける（events.json には書かない）。
 * 音声の出典はこのモジュール 1 か所なので、字幕（factSpeech）と音声がずれない。
 */
export function withFactSpeech(event: GameEventDef): GameEventDef {
  const factSpeech = FACT_SPEECH[event.id];
  return factSpeech ? { ...event, factSpeech } : event;
}

/** 掛け合いのあとに置く 1 行（選択イベントは問いかけ、自動適用は予告）。 */
export function eventOpeningTail(event: GameEventDef): string {
  return (event.choices?.length ?? 0) > 0
    ? EVENT_RESULT_LINES.choicePrompt
    : EVENT_RESULT_LINES.autoApplied;
}

/** 選んだ選択肢の読み上げ。名前を出さないので CPU の選択でもそのまま使える。 */
export function choiceMadeSpeech(label: string): string {
  return `『${CHOICE_LABEL_SPEECH[label] ?? label}』を選びました。`;
}

/** 効果がプラスか（cash / cash_pct / per_property だけを見る）。 */
function isGain(effect: Effect): boolean {
  if (effect.op === 'cash') return effect.amount >= 0;
  if (effect.op === 'cash_pct') return effect.pct >= 0;
  if (effect.op === 'per_property') return effect.perProperty >= 0;
  return true;
}

/** 適用済みの fx から賭けの勝敗を読む（applyEffect が押すトーストと同じ文字列）。 */
export function gambleOutcomeOf(emitted: readonly Fx[]): 'win' | 'lose' | null {
  for (const fx of emitted) {
    if (fx.t !== 'toast') continue;
    if (fx.text === GAMBLE_WIN_TOAST) return 'win';
    if (fx.text === GAMBLE_LOSE_TOAST) return 'lose';
  }
  return null;
}

/** 効果の種類から結果の 1 文を選ぶ（優先度の高いものだけを読む）。未知の op は無言。 */
function effectResultSpeech(effects: readonly Effect[]): string | null {
  const L = EVENT_RESULT_LINES;
  const pick = <T extends Effect['op']>(op: T): Extract<Effect, { op: T }> | undefined =>
    effects.find((effect): effect is Extract<Effect, { op: T }> => effect.op === op);

  if (pick('sell')) return L.sold;
  if (pick('piper')) return L.piperMoved;
  if (pick('skip')) return L.skipTurn;
  if (pick('realm') || pick('move')) return L.forcedMove;
  const city = pick('city_mod');
  if (city) {
    if (city.kind === 'damage') return L.cityDamage;
    if (city.kind === 'blockade') return L.cityBlockade;
    return L.cityUp;
  }
  const industry = pick('industry_mod');
  if (industry) return industry.mult > 1 ? L.industryUp : L.industryDown;
  const price = pick('price_mod');
  if (price) return price.mult > 1 ? L.priceUp : L.priceDown;
  if (pick('card')) return L.cardGain;
  const money = pick('cash') ?? pick('cash_pct') ?? pick('per_property');
  if (money) {
    const gain = isGain(money);
    if (money.who === 'all') return gain ? L.allGain : L.allPay;
    if (money.who === 'self') return gain ? L.cashGain : L.cashLoss;
    return L.otherMoney;
  }
  return null;
}

/**
 * 1 イベントを解決したあとの結果ナレーション。数値は画面に任せ、声は種類だけ。
 * `emitted` は applyEffects が今回押した fx（賭けの勝敗をトーストから読む）。
 * 効果が無ければ何も読まない（null）。
 */
export function eventResultSpeech(
  effects: readonly Effect[] | undefined,
  emitted: readonly Fx[],
): string | null {
  const outcome = gambleOutcomeOf(emitted);
  if (outcome === 'win') return EVENT_RESULT_LINES.gambleWin;
  if (outcome === 'lose') return EVENT_RESULT_LINES.gambleLose;
  const list = effects ?? [];
  if (list.length === 0) return null;
  return effectResultSpeech(list);
}

/**
 * 取り立て屋のメッセージを読み上げる文。メッセージ本体はプレイヤー名入りで音声化できないため、
 * 名前を落とした固定文を声にし、名前は字幕（msgwin）とログに残す。
 * 名前を含まないメッセージ（変身・退散）はそのまま読む。
 */
export const PIPER_MESSAGE_NARRATION = {
  /** 「目的地から最も遠い ○○ に取り立て屋が憑いた！」 */
  farthest: '目的地から最も遠い人に取り立て屋が憑きました！',
  /** 「○○ が通過した ○○ に取り立て屋を押し付けた！」「○○ は取り立て屋を ○○ に押し付けた！」 */
  passedOn: '取り立て屋を押し付けました！',
  /** 「イベントの力で ○○ に取り立て屋が移った！」 */
  byEvent: 'イベントの力で取り立て屋が移りました！',
  /** 変身・退散（名前なしのメッセージはそのまま読むが、既定文も用意する） */
  changed: '取り立て屋が姿を変えました！',
  /** 想定外のメッセージ用（無音にしない） */
  generic: '取り立て屋が動きました！',
  /** 名前を含まないメッセージはそのまま読めるよう、表にも入れておく。 */
  wokeUp: 'ブラック取り立て屋が目を覚ました。',
  crowned: 'ブラック取り立て屋が王冠をかぶった。',
  left: 'キング取り立て屋は満足して、どこかへ去っていった。',
  shrank: 'キングは飽きて、ただの笛吹きに戻った。',
} as const;

/**
 * 取り立て屋の msgwin メッセージ（プレイヤー名を含みうる）→ 読み上げ文。
 * 名前は文の途中に差し込まれるだけなので、文頭・語尾で判別できる。
 */
export function piperMessageNarration(message: string): string {
  const L = PIPER_MESSAGE_NARRATION;
  // 名前を含まないメッセージはそのまま読む（字幕と声が一致する）。
  if (message === L.wokeUp || message === L.crowned || message === L.left || message === L.shrank) {
    return message;
  }
  if (message.startsWith('目的地から最も遠い')) return L.farthest;
  if (message.startsWith('イベントの力で')) return L.byEvent;
  if (message.includes('押し付けた')) return L.passedOn;
  return message.startsWith('ブラック') || message.startsWith('キング') ? L.changed : L.generic;
}

/**
 * gen-voice 用: イベント本編で再生しうる全ナレーション（narrator の声で生成する）。
 * 見出し・事実・問いかけ／予告・選択・結果を 1 か所から列挙するので、字幕と音声がずれない。
 */
export function allEventSpeechTexts(events: readonly GameEventDef[]): string[] {
  const texts: string[] = [];
  for (const event of events) {
    // weight 0 は取り立て屋の示談などコード定義の専用イベント。本編の say 経路を通らない
    // （engine が id で先に解決する）ので、ナレーションも生成しない。
    if (event.weight <= 0) continue;
    texts.push(...eventOpeningSpeech(event));
    texts.push(eventOpeningTail(event));
    for (const choice of event.choices ?? []) texts.push(choiceMadeSpeech(choice.label));
  }
  texts.push(...Object.values(EVENT_RESULT_LINES));
  texts.push(...Object.values(PIPER_MESSAGE_NARRATION));
  return texts;
}

/** データ検証用: 読み上げ表のキー（イベント id → 読み上げ文）。 */
export const EVENT_SPEECH_TABLES = {
  title: TITLE_SPEECH,
  fact: FACT_SPEECH,
  choice: CHOICE_LABEL_SPEECH,
} as const;