import { of } from 'rxjs';
import { fetchAllPages, Page } from './fetch-all-pages';

describe('fetchAllPages', () => {
  const items = Array.from({ length: 5 }, (_, i) => i + 1);
  const pageOf = (limit: number, offset: number): Page<number> => ({ count: items.length, results: items.slice(offset, offset + limit) });

  it('keeps asking for the next page until every item is loaded', () => {
    const calls: number[] = [];
    let result: number[] = [];

    fetchAllPages((limit, offset) => { calls.push(offset); return of(pageOf(limit, offset)); }, 2).subscribe(all => result = all);

    expect(calls).toEqual([0, 2, 4]);
    expect(result).toEqual([1, 2, 3, 4, 5]);
  });

  it('asks only once when everything fits on the first page', () => {
    const calls: number[] = [];

    fetchAllPages((limit, offset) => { calls.push(offset); return of(pageOf(limit, offset)); }, 10).subscribe();

    expect(calls).toEqual([0]);
  });

  it('stops when the server returns an empty page even if the count says more', () => {
    const calls: number[] = [];

    fetchAllPages((limit, offset) => { calls.push(offset); return of({ count: 99, results: offset === 0 ? [1] : [] }); }, 1).subscribe();

    expect(calls).toEqual([0, 1]);
  });
});
