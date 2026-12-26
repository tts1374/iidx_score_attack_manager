import React from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import type { TournamentDetailChart, TournamentDetailItem } from '@iidx/db';
import { AppServicesProvider } from '../services/context';
import { BatchRegisterPage } from './BatchRegisterPage';

afterEach(cleanup);

it('confirms replacement before opening the camera when saved evidence cannot be read', async () => {
  const chart: TournamentDetailChart = {
    chartId: 100, title: 'AA', playStyle: 'SP', difficulty: 'ANOTHER', level: '12',
    resolveIssue: null, submitted: true, updateSeq: 1, needsSend: true, fileDeleted: false,
  };
  const detail = { tournamentUuid: 'local', remoteTournamentId: 'remote', charts: [chart] } as TournamentDetailItem;
  const services = {
    appDb: {
      getPlayerProfile: vi.fn().mockResolvedValue({ djName: 'PLAYER', defaultPlayEnv: 'AC' }),
      getEvidenceRecord: vi.fn().mockResolvedValue({ updateSeq: 1, fileDeleted: false }),
      getEvidenceRelativePath: vi.fn().mockResolvedValue('evidences/local/100.jpg'),
    },
    opfs: { fileExists: vi.fn().mockResolvedValue(true), readFile: vi.fn().mockRejectedValue(new Error('read failed')) },
  };
  const { container } = render(<AppServicesProvider services={services as never}>
    <BatchRegisterPage detail={detail} onSaved={vi.fn()} />
  </AppServicesProvider>);
  await screen.findByText('画像を確認してください');
  const camera = container.querySelector<HTMLInputElement>('input[capture]')!;
  const openCamera = vi.spyOn(camera, 'click');

  await userEvent.click(screen.getByRole('button', { name: '撮影する' }));
  expect(openCamera).not.toHaveBeenCalled();
  const dialog = within(screen.getByRole('dialog', { name: '画像差替' }));
  expect(dialog.getByText(/復元できません/)).toBeTruthy();
  expect(dialog.getByRole('button', { name: '画像を選ぶ' })).toBeTruthy();
  await userEvent.click(dialog.getByRole('button', { name: 'キャンセル' }));
  expect(openCamera).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: '撮影する' }));
  await userEvent.click(within(screen.getByRole('dialog', { name: '画像差替' })).getByRole('button', { name: '撮影する' }));
  expect(openCamera).toHaveBeenCalledOnce();
});
