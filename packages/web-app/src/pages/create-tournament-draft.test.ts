import { describe, expect, it } from 'vitest';

import {
  buildCreateTournamentInput,
  createEmptyChartDraft,
  createInitialTournamentDraft,
  formatIsoDate,
  normalizeHashtagForDisplay,
  parseIsoDate,
  resolveCreateTournamentValidation,
  resolveNextMonthDateRange,
  resolveRangeDayCount,
  resolveSelectedChartOption,
  restoreCreateTournamentDraft,
  type CreateTournamentDraft,
} from './create-tournament-draft';

function buildValidDraft(): CreateTournamentDraft {
  const row1 = {
    ...createEmptyChartDraft(),
    key: 'row-1',
    query: 'Song 1',
    selectedSong: {
      musicId: 2001,
      title: 'Song 1',
      version: '31',
    },
    options: [
      {
        musicId: 2001,
        title: 'Song 1',
        version: '31',
      },
    ],
    selectedChartId: 1001,
    chartOptions: [
      {
        chartId: 1001,
        musicId: 2001,
        playStyle: 'SP',
        difficulty: 'HYPER',
        level: '10',
        isActive: 1,
      },
    ],
  };
  const row2 = {
    ...createEmptyChartDraft(),
    key: 'row-2',
    query: 'Song 2',
    selectedSong: {
      musicId: 2002,
      title: 'Song 2',
      version: '31',
    },
    options: [
      {
        musicId: 2002,
        title: 'Song 2',
        version: '31',
      },
    ],
    selectedChartId: 1002,
    chartOptions: [
      {
        chartId: 1002,
        musicId: 2002,
        playStyle: 'DP',
        difficulty: 'ANOTHER',
        level: '12',
        isActive: 1,
      },
    ],
  };
  return {
    tournamentUuid: 'd57d0df0-9a1c-4c5f-a1a2-90f4d183edc1',
    name: '  Test Tournament  ',
    owner: '  Organizer  ',
    hashtag: '  hash_tag  ',
    startDate: '2026-02-01',
    endDate: '2026-02-28',
    rows: [row1, row2],
  };
}

describe('create tournament draft helpers', () => {
  it('restores online fields, safe rules and positive integer notes without enabling old drafts', () => {
    const draft = buildValidDraft();
    expect(restoreCreateTournamentDraft(draft)).toMatchObject({ onlineEnabled: false, organizerName: '', ruleSummary: '' });
    const restored = restoreCreateTournamentDraft({ ...draft, onlineEnabled: true, organizerName: 'Host', ruleSummary: 'Rules',
      rows: draft.rows.map((row) => ({ ...row, ruleType: 'miss_count', chartOptions: row.chartOptions.map((chart) => ({ ...chart, notes: 1234 })) })),
    });
    expect(restored).toMatchObject({ onlineEnabled: true, organizerName: 'Host', ruleSummary: 'Rules' });
    expect(restored?.rows[0]).toMatchObject({ ruleType: 'miss_count', chartOptions: [{ notes: 1234 }] });
    for (const notes of [0, -1, 1.5, '1234', null]) {
      const malformed = restoreCreateTournamentDraft({ ...draft, rows: [{ ...draft.rows[0], ruleType: 'unknown',
        chartOptions: [{ ...draft.rows[0]!.chartOptions[0], notes }] }] });
      expect(malformed?.rows[0]).toMatchObject({ ruleType: 'ex_score', chartOptions: [{ notes: null }] });
    }
  });

  it('checks optional organizer and rules limits only for online drafts', () => {
    const draft = { ...buildValidDraft(), organizerName: 'x'.repeat(51), ruleSummary: 'x'.repeat(501) };
    const local = resolveCreateTournamentValidation(draft, '2026-02-01');
    expect(local.canProceed).toBe(true);
    expect(local).not.toHaveProperty('organizerNameError');
    expect(buildCreateTournamentInput(draft, [1001, 1002])).toEqual(buildCreateTournamentInput(buildValidDraft(), [1001, 1002]));
    expect(resolveCreateTournamentValidation({ ...draft, onlineEnabled: true }, '2026-02-01')).toMatchObject({ canProceed: false,
      organizerNameError: 'score_attack.create.organizer_name_limit', ruleSummaryError: 'score_attack.create.rule_summary_limit' });
    expect(resolveCreateTournamentValidation({ ...draft, onlineEnabled: true, organizerName: 'x'.repeat(50), ruleSummary: 'x'.repeat(500) }, '2026-02-01').canProceed).toBe(true);
  });
  it('creates initial draft with one row', () => {
    const draft = createInitialTournamentDraft('2026-02-18');
    expect(draft.tournamentUuid).toMatch(/^[0-9a-f-]{36}$/i);
    expect(draft.tournamentUuid).toHaveLength(36);
    expect(draft.startDate).toBe('2026-02-18');
    expect(draft.endDate).toBe('2026-02-18');
    expect(draft.rows).toHaveLength(1);
    expect(draft.rows[0]?.playStyle).toBe('SP');
  });

  it('validates draft and detects duplicates', () => {
    const draft = buildValidDraft();
    const valid = resolveCreateTournamentValidation(draft, '2026-02-15');
    expect(valid.canProceed).toBe(true);
    expect(valid.incompleteChartRowCount).toBe(0);
    expect(valid.selectedChartIds).toEqual([1001, 1002]);

    const duplicated = {
      ...draft,
      rows: draft.rows.map((row) => ({ ...row, selectedChartId: 1001 })),
    };
    const invalid = resolveCreateTournamentValidation(duplicated, '2026-02-15');
    expect(invalid.canProceed).toBe(false);
    expect(invalid.duplicateChartIds.has(1001)).toBe(true);
  });

  it('counts chart cards with missing song or difficulty as incomplete', () => {
    const draft = buildValidDraft();
    draft.rows[0] = {
      ...draft.rows[0]!,
      selectedSong: null,
      selectedChartId: null,
    };
    const validation = resolveCreateTournamentValidation(draft, '2026-02-15');
    expect(validation.incompleteChartRowCount).toBe(1);
    expect(validation.canProceed).toBe(false);
  });

  it('treats hash-only hashtag as empty', () => {
    const draft = {
      ...buildValidDraft(),
      hashtag: '  ###  ',
    };
    const validation = resolveCreateTournamentValidation(draft, '2026-02-15');
    expect(validation.hashtagError).toBe('create_tournament.validation.hashtag_required');
    expect(validation.canProceed).toBe(false);
  });

  it('builds db input with trimmed text values', () => {
    const draft = buildValidDraft();
    const validation = resolveCreateTournamentValidation(draft, '2026-02-15');
    const input = buildCreateTournamentInput(draft, validation.selectedChartIds);
    expect(input).toEqual({
      tournamentUuid: 'd57d0df0-9a1c-4c5f-a1a2-90f4d183edc1',
      tournamentName: 'Test Tournament',
      owner: '',
      hashtag: 'hash_tag',
      startDate: '2026-02-01',
      endDate: '2026-02-28',
      chartIds: [1001, 1002],
    });
  });

  it('does not require owner for create validation', () => {
    const draft = {
      ...buildValidDraft(),
      owner: '   ',
    };
    const validation = resolveCreateTournamentValidation(draft, '2026-02-15');
    expect(validation.canProceed).toBe(true);
    expect(validation.missingBasicFields).not.toContain('create_tournament.field.owner.label_plain');
  });

  it('formats hashtag and resolves selected chart', () => {
    expect(normalizeHashtagForDisplay('abc')).toBe('#abc');
    expect(normalizeHashtagForDisplay('#abc')).toBe('#abc');
    expect(normalizeHashtagForDisplay('###abc')).toBe('#abc');
    expect(normalizeHashtagForDisplay('＃スコアタ')).toBe('#スコアタ');
    expect(normalizeHashtagForDisplay('###大会 2026')).toBe('#大会2026');
    expect(normalizeHashtagForDisplay('  全角 スペース  ')).toBe('#全角スペース');
    expect(normalizeHashtagForDisplay('')).toBe('');

    const row = buildValidDraft().rows[0]!;
    const selected = resolveSelectedChartOption(row);
    expect(selected?.chartId).toBe(1001);
  });

  it('normalizes hashtag before building db input', () => {
    const draft = {
      ...buildValidDraft(),
      hashtag: '  ###　大会 2026  ',
    };
    const validation = resolveCreateTournamentValidation(draft, '2026-02-15');
    const input = buildCreateTournamentInput(draft, validation.selectedChartIds);
    expect(input.hashtag).toBe('大会2026');
  });

  it('rejects period when end date is before today', () => {
    const draft = {
      ...buildValidDraft(),
      startDate: '2026-01-01',
      endDate: '2026-02-14',
    };
    const validation = resolveCreateTournamentValidation(draft, '2026-02-15');
    expect(validation.periodError).toBe('create_tournament.validation.end_date_from_today');
    expect(validation.canProceed).toBe(false);
  });

  it('resolves next month range and day count', () => {
    const nextMonth = resolveNextMonthDateRange('2026-02-19');
    expect(nextMonth).toEqual({
      startDate: '2026-03-01',
      endDate: '2026-03-31',
    });
    expect(resolveRangeDayCount('2026-02-19', '2026-03-15')).toBe(25);
    expect(resolveRangeDayCount('2026-02-19', '2026-02-19')).toBe(1);

    const parsed = parseIsoDate('2026-03-15');
    expect(parsed).not.toBeNull();
    expect(formatIsoDate(parsed!)).toBe('2026-03-15');
  });

  it('restores draft from persisted payload and sanitizes invalid fields', () => {
    const restored = restoreCreateTournamentDraft({
      tournamentUuid: '',
      name: '  copied  ',
      owner: 'owner',
      hashtag: '#hash',
      startDate: '2026-03-01',
      endDate: '2026-03-31',
      rows: [
        {
          key: 'row-a',
          query: 'Song A',
          selectedSong: { musicId: 5001, title: 'Song A', version: '31' },
          options: [{ musicId: 5001, title: 'Song A', version: '31' }],
          playStyle: 'SP',
          chartOptions: [{ chartId: 7001, musicId: 5001, playStyle: 'SP', difficulty: 'ANOTHER', level: '12', isActive: 1 }],
          selectedChartId: 7001,
          loading: false,
        },
        {
          key: '',
          selectedSong: { musicId: -1, title: '', version: '' },
          chartOptions: [],
          selectedChartId: 'abc',
          playStyle: 'ZZ',
        },
      ],
    });
    expect(restored).not.toBeNull();
    expect(restored!.name).toBe('  copied  ');
    expect(restored!.owner).toBe('');
    expect(restored!.rows).toHaveLength(2);
    expect(restored!.rows[0]?.selectedChartId).toBe(7001);
    expect(restored!.rows[1]?.playStyle).toBe('SP');
    expect(restored!.rows[1]?.selectedChartId).toBeNull();
  });
});
