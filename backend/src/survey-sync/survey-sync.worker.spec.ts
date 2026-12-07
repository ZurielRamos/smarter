import { nextPullDelay, PULL_MAX_MS, PULL_MIN_MS } from './survey-sync.worker';
describe('Intervalo de lectura de Survey', () => {
  it('sin cambios dobla la espera hasta 10 minutos; con cambios vuelve a 1 minuto', () => {
    const seq: number[] = [];
    let d = PULL_MIN_MS;
    for (let i = 0; i < 6; i++) seq.push((d = nextPullDelay(d, 0)) / 60_000);
    expect(seq).toEqual([2, 4, 8, 10, 10, 10]);
    expect(nextPullDelay(PULL_MAX_MS, 3)).toBe(PULL_MIN_MS);
  });
});
