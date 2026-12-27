import { useState, type ReactNode } from 'react';

import type { ExtensionFormField, ExtensionUiNode } from '@/lib/rpc/extensions';
import { Button, Input, Select, Textarea } from '@/ui/controls';

function fieldValue(field: ExtensionFormField): string | number | boolean | null {
  if (field.value !== undefined) return field.value;
  if (field.kind === 'checkbox') return false;
  if (field.kind === 'number') return null;
  if (field.kind === 'select') return field.options?.[0]?.value ?? null;
  return '';
}

export function ExtensionForm({
  node,
  onAction,
  busy,
}: {
  node: Extract<ExtensionUiNode, { type: 'form' }>;
  onAction: (action: string, values: Record<string, unknown>) => void;
  busy: boolean;
}): ReactNode {
  const [values, setValues] = useState<Record<string, string | number | boolean | null>>(() =>
    Object.fromEntries(node.fields.map((field) => [field.name, fieldValue(field)])),
  );
  const setValue = (name: string, value: string | number | boolean | null): void =>
    setValues((current) => ({ ...current, [name]: value }));
  return (
    <form
      className="@container flex min-w-0 max-w-xl flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) onAction(node.action, values);
      }}
    >
      {node.fields.map((field) => {
        const value = values[field.name];
        return (
          <label key={field.name} className="grid min-w-0 items-center gap-1 text-body @min-[18rem]:grid-cols-[7rem_minmax(0,1fr)] @min-[18rem]:gap-2">
            <span className="min-w-0 break-words text-dim">{field.label}</span>
            {field.kind === 'checkbox' ? (
              <input
                type="checkbox"
                checked={Boolean(value)}
                onChange={(event) => setValue(field.name, event.target.checked)}
                className="size-3.5 accent-brand focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-brand"
              />
            ) : field.kind === 'select' ? (
              <Select
                value={String(value ?? '')}
                onChange={(event) => {
                  const option = field.options?.find((item) => String(item.value) === event.target.value);
                  setValue(field.name, option ? option.value ?? null : event.target.value);
                }}
                className="w-full"
              >
                {(field.options ?? []).map((option) => (
                  <option key={String(option.value)} value={String(option.value)}>
                    {option.label}
                  </option>
                ))}
              </Select>
            ) : field.kind === 'textarea' ? (
              <Textarea
                value={String(value ?? '')}
                placeholder={field.placeholder}
                rows={3}
                onChange={(event) => setValue(field.name, event.target.value)}
                className="w-full resize-y"
              />
            ) : (
              <Input
                type={field.kind === 'number' ? 'number' : 'text'}
                value={value === null || value === undefined ? '' : String(value)}
                placeholder={field.placeholder}
                onChange={(event) =>
                  setValue(
                    field.name,
                    field.kind === 'number'
                      ? event.target.value === ''
                        ? null
                        : Number(event.target.value)
                      : event.target.value,
                  )
                }
                className="w-full"
              />
            )}
          </label>
        );
      })}
      <div>
        <Button type="submit" variant="primary" disabled={busy}>{node.submitLabel ?? '提交'}</Button>
      </div>
    </form>
  );
}
