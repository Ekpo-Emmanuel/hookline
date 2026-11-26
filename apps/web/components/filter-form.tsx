/**
 * Filters as a plain GET form: submitting it writes them into the address bar, with or
 * without JavaScript, and starts again at the newest page.
 */
import Link from 'next/link';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';

export interface Choice {
  value: string;
  label: string;
}

export type FilterField = { name: string; label: string } & (
  { kind: 'select'; choices: Choice[] } | { kind: 'text' } | { kind: 'time' }
);

export function FilterForm({
  path,
  fields,
  values,
}: Readonly<{ path: string; fields: FilterField[]; values: Record<string, string> }>) {
  return (
    // The key makes the fields show the new values after a client navigation.
    <form
      key={JSON.stringify(values)}
      action={path}
      method="get"
      aria-label="Filters"
      className="mb-4 flex flex-wrap items-end gap-3"
    >
      {fields.map((field) => (
        <label key={field.name} className="flex flex-col gap-1 text-xs font-medium">
          {field.label}
          <Control field={field} value={values[field.name] ?? ''} />
        </label>
      ))}
      <Button type="submit">Apply</Button>
      <Link prefetch={false} href={path} className={buttonVariants({ variant: 'ghost' })}>
        Clear
      </Link>
    </form>
  );
}

function Control({ field, value }: Readonly<{ field: FilterField; value: string }>) {
  if (field.kind === 'select') {
    return (
      <NativeSelect name={field.name} defaultValue={value} className="max-w-56">
        <NativeSelectOption value="">Any</NativeSelectOption>
        {field.choices.map((choice) => (
          <NativeSelectOption key={choice.value} value={choice.value}>
            {choice.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    );
  }
  return field.kind === 'time' ? (
    <Input type="datetime-local" name={field.name} defaultValue={value} step={1} />
  ) : (
    <Input type="text" name={field.name} defaultValue={value} maxLength={255} />
  );
}
