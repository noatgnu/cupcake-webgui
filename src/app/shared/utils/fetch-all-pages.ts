import { EMPTY, Observable } from 'rxjs';
import { expand, reduce } from 'rxjs/operators';

export interface Page<T> {
  count: number;
  results: T[];
}

export function fetchAllPages<T>(load: (limit: number, offset: number) => Observable<Page<T>>, pageSize = 500): Observable<T[]> {
  return load(pageSize, 0).pipe(
    expand((page, index) => {
      const offset = (index + 1) * pageSize;
      return offset < page.count && page.results.length > 0 ? load(pageSize, offset) : EMPTY;
    }),
    reduce((all, page) => all.concat(page.results), [] as T[])
  );
}
