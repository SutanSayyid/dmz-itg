import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useState, type ComponentProps, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { Button } from './button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './select';

/** Scroll container with a frozen header (GLOBAL-DESIGN: tables freeze their header). */
export function Table({ className, maxHeight = 'max-h-[560px]', ...props }: ComponentProps<'table'> & { maxHeight?: string }) {
  return (
    <div className={cn('relative w-full overflow-auto', maxHeight)}>
      <table className={cn('w-full caption-bottom border-separate border-spacing-0 text-[14px]', className)} {...props} />
    </div>
  );
}

export function TableHead({ className, ...props }: ComponentProps<'th'>) {
  return (
    <th
      className={cn(
        'glass-strong sticky top-0 z-10 h-9 border-b px-3 text-left align-middle text-[12px] font-medium whitespace-nowrap text-muted shadow-none',
        className,
      )}
      {...props}
    />
  );
}

export function TableRow({ className, ...props }: ComponentProps<'tr'>) {
  return <tr className={cn('transition-colors duration-100 hover:bg-hover/70', className)} {...props} />;
}

export function TableCell({ className, ...props }: ComponentProps<'td'>) {
  return <td className={cn('h-11 border-b border-line px-3 py-2 align-middle', className)} {...props} />;
}

export const PAGE_SIZES = [10, 20, 50] as const;

/** Client-side pagination with 10 / 20 / 50 rows per page. */
export function usePagination<T>(rows: T[], initial: (typeof PAGE_SIZES)[number] = 10) {
  const [size, setSize] = useState<number>(initial);
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const current = Math.min(page, pages - 1);
  return {
    rows: rows.slice(current * size, current * size + size),
    footer: (
      <Pagination
        total={rows.length}
        page={current}
        pages={pages}
        size={size}
        onPage={setPage}
        onSize={(s) => {
          setSize(s);
          setPage(0);
        }}
      />
    ),
  };
}

function Pagination(p: { total: number; page: number; pages: number; size: number; onPage: (n: number) => void; onSize: (n: number) => void }) {
  const from = p.total === 0 ? 0 : p.page * p.size + 1;
  const to = Math.min(p.total, (p.page + 1) * p.size);
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-3 py-2 text-[13px] text-muted">
      <div className="flex items-center gap-2">
        <span>Rows</span>
        <Select value={String(p.size)} onValueChange={(v) => p.onSize(Number(v))}>
          <SelectTrigger className="h-8 w-[72px] font-mono tabular" aria-label="Rows per page">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PAGE_SIZES.map((s) => (
              <SelectItem key={s} value={String(s)} className="font-mono">
                {s}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="flex items-center gap-2">
        <span className="font-mono tabular">
          {from}–{to} of {p.total}
        </span>
        <Button variant="ghost" size="icon-sm" aria-label="Previous page" disabled={p.page === 0} onClick={() => p.onPage(p.page - 1)}>
          <ChevronLeft />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="Next page" disabled={p.page >= p.pages - 1} onClick={() => p.onPage(p.page + 1)}>
          <ChevronRight />
        </Button>
      </div>
    </div>
  );
}

export function TableEmpty({ colSpan, children }: { colSpan: number; children: ReactNode }) {
  return (
    <tr>
      <td colSpan={colSpan} className="px-3 py-10 text-center text-[13px] text-muted">
        {children}
      </td>
    </tr>
  );
}
