import { parseHandles } from './fee-config';

describe('parseHandles (Admin > Settings > Featured vendors)', () => {
  it('reads shop handles however they are typed', () => {
    expect(parseHandles('xqshotz, @Other-Shop  https://vendlymarketplace.com/v/third,xqshotz')).toEqual(['xqshotz', 'other-shop', 'third']);
    expect(parseHandles('')).toEqual([]);
    expect(parseHandles(undefined)).toEqual([]);
  });
});
