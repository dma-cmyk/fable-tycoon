// CPU が札を捨てる・守るときの価値表。
//
// `cpu.ts` の捨て札選択と、取り立て屋の特報（手札の保管料）が同じ尺度を使うため、
// 循環 import を避けてここに置く。値は既存の cpu.ts の表から動かしていない。

const CARD_VALUE: Readonly<Record<string, number>> = {
  shield: 100,
  golden_egg: 85,
  subsidy: 75,
  bailout: 70,
  piper_pass: 65,
  tariff: 60,
  takeover: 55,
  stop: 50,
  express3: 45,
  pegasus: 40,
  rocket: 80,
  express2: 35,
  carpet: 30,
  insider: 20,
  underdog: 90,
  // report 156 §3 note 1: 新札の捨て値（既存 CARD_VALUE と同じ尺度）
  red_hood_insurance: 65,
  mirror_objection: 80,
  pumpkin_relief: 45,
  straw_liquidation: 40,
  wolf_monopoly_levy: 55,
  dwarf_branch_tour: 55,
  rabbit_deadline: 35,
  piper_settlement: 60,
};

/** 未知の札は 50（既存 cpu.ts のフォールバックと同じ）。 */
export function cardCpuValue(cardId: string): number {
  return CARD_VALUE[cardId] ?? 50;
}
