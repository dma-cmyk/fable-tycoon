import { describe, expect, it } from 'vitest';
import { GAME_DATA } from '../data/index';
import { JOURNEY_BADGE_THREE_REGIONS, newPassportStamps, passportState } from './passport';
import type { CityRecord } from './types';

function visit(cityId: string, year = 1, month = 4): CityRecord {
  return { cityId, firstVisit: { year, month } };
}

const REALM_CITY = {
  heaven: GAME_DATA.cities.find((city) => city.realm === 'heaven')!.id,
  hell: GAME_DATA.cities.find((city) => city.realm === 'hell')!.id,
  space: GAME_DATA.cities.find((city) => city.realm === 'space')!.id,
};

describe('passport stamps', () => {
  it('starts at 0 / 14 with no visits', () => {
    const state = passportState({ cities: [], journeyBadges: [] });
    expect(state.achieved).toBe(0);
    expect(state.total).toBe(14);
    expect(state.stamps.filter((stamp) => stamp.kind === 'region')).toHaveLength(11);
    expect(state.stamps.filter((stamp) => stamp.kind === 'realm')).toHaveLength(3);
    expect(state.journey).toBe(false);
  });

  it('stamps a ground region once, no matter how many cities in it are visited', () => {
    const one = passportState({ cities: [visit('tokyo')], journeyBadges: [] });
    expect(one.worldAchieved).toBe(1);
    expect(one.stamps.find((stamp) => stamp.id === 'region:east_asia')).toMatchObject({
      achieved: true,
      cities: 1,
    });
    const two = passportState({ cities: [visit('tokyo'), visit('seoul')], journeyBadges: [] });
    expect(two.worldAchieved).toBe(1);
    expect(two.stamps.find((stamp) => stamp.id === 'region:east_asia')?.cities).toBe(2);
    const three = passportState({ cities: [visit('tokyo'), visit('seoul'), visit('paris')], journeyBadges: [] });
    expect(three.worldAchieved).toBe(2);
  });

  it('counts otherworldly worlds separately and never as ground regions', () => {
    const state = passportState({
      cities: [visit(REALM_CITY.heaven), visit(REALM_CITY.hell), visit(REALM_CITY.space), visit('tokyo')],
      journeyBadges: [],
    });
    expect(state.realmAchieved).toBe(3);
    expect(state.worldAchieved).toBe(1);
    expect(state.achieved).toBe(4);
    expect(state.stamps.find((stamp) => stamp.id === 'realm:hell')).toMatchObject({ achieved: true });
  });

  it('reads the one-run three-region badge from the stored journey badges only', () => {
    expect(passportState({ cities: [visit('tokyo'), visit('paris'), visit('cairo')], journeyBadges: [] }).journey).toBe(
      false,
    );
    expect(
      passportState({
        cities: [visit('tokyo'), visit('paris'), visit('cairo')],
        journeyBadges: [{ badgeId: JOURNEY_BADGE_THREE_REGIONS, at: 1 }],
      }).journey,
    ).toBe(true);
  });
});

describe('new passport stamps for one run', () => {
  it('does not announce a region that another earlier city already stamped', () => {
    const snapshot = {
      cities: [visit('tokyo'), visit('seoul')],
      journeyBadges: [],
    };
    expect(newPassportStamps(snapshot, ['seoul'])).toEqual([]);
  });

  it('announces a region once when the run brings several cities of it', () => {
    const snapshot = {
      cities: [visit('tokyo'), visit('seoul')],
      journeyBadges: [],
    };
    expect(newPassportStamps(snapshot, ['tokyo', 'seoul'])).toEqual(['東アジア']);
  });

  it('announces a new region and a new realm separately', () => {
    const snapshot = {
      cities: [visit('tokyo'), visit('paris'), visit(REALM_CITY.space)],
      journeyBadges: [],
    };
    expect(newPassportStamps(snapshot, ['paris'])).toEqual(['ヨーロッパ']);
    expect(newPassportStamps(snapshot, [REALM_CITY.space])).toEqual(['宇宙']);
  });

  it('ignores monopoly-only city records', () => {
    const snapshot = {
      cities: [{ cityId: 'paris', firstMonopoly: { year: 2, month: 1 } }],
      journeyBadges: [],
    };
    expect(newPassportStamps(snapshot, ['paris'])).toEqual([]);
  });
});