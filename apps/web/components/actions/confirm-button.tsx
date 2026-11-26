'use client';

import { useState } from 'react';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import type { ActionResult } from '@/lib/action-result';
import { ActionError } from './messages';
import { useAction } from './use-action';

/** A button that asks before it acts. A failure keeps the question open. */
export function ConfirmButton({
  label,
  accessibleLabel,
  title,
  description,
  confirmLabel,
  action,
}: Readonly<{
  label: string;
  /** Says which row the button is for. It starts with the visible label. */
  accessibleLabel: string;
  title: string;
  description: string;
  confirmLabel: string;
  action: () => Promise<ActionResult<null>>;
}>) {
  const [open, setOpen] = useState(false);
  const { run, pending, error, clearError } = useAction();

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        clearError();
        setOpen(next);
      }}
    >
      <AlertDialogTrigger render={<Button variant="outline" aria-label={accessibleLabel} />}>
        {label}
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <ActionError error={error} />
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <Button
            disabled={pending}
            onClick={() => {
              run(action, () => {
                setOpen(false);
              });
            }}
          >
            {confirmLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
