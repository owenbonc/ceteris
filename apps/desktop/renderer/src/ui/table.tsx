// A plain table: text cells read left to right and wrap; a numeric cell opts in to the right edge and tabular figures,
// so a column of numbers lines up by its digits (section 10).
import type { ComponentProps } from 'react';
import { cx } from './buttons';

export function Table({ className, ...rest }: ComponentProps<'table'>) {
  return <table className={cx('tbl', className)} {...rest} />;
}

type CellProps = { num?: boolean };

export function Th({ num = false, className, ...rest }: ComponentProps<'th'> & CellProps) {
  return <th className={cx(num && 'num', className)} {...rest} />;
}

export function Td({ num = false, className, ...rest }: ComponentProps<'td'> & CellProps) {
  return <td className={cx(num && 'num', className)} {...rest} />;
}
