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
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import type { ReplayFilter } from '@/lib/action-input';
import { REPLAY_BATCH } from '@/lib/limits';
import { previewReplay, replayDelivery, replayMatching } from '@/lib/actions';
import { ActionError, ActionStatus } from './messages';
import { useAction } from './use-action';

const deliveries = (count: number) => `${String(count)} ${count === 1 ? 'delivery' : 'deliveries'}`;

/** Stays in the page after the delivery is pending again, to say what happened. */
export function ReplayOne({
  id,
  attemptCount,
  dead,
}: Readonly<{ id: string; attemptCount: number; dead: boolean }>) {
  const { run, pending, error } = useAction();
  const [done, setDone] = useState(false);

  return (
    <div className="flex flex-col items-start gap-2">
      {dead && (
        <>
          <Button
            disabled={pending}
            onClick={() => {
              setDone(false);
              // The count that this page shows: if the delivery has run since, no replay.
              run(
                () => replayDelivery(id, attemptCount),
                () => {
                  setDone(true);
                },
              );
            }}
          >
            Replay
          </Button>
          <p className="text-xs text-muted-foreground">
            Grants a new retry budget. The delivery keeps its ID, so a receiver that already
            recorded it will skip it.
          </p>
        </>
      )}
      <ActionStatus message={done ? 'Replayed. The delivery is pending again.' : undefined} />
      <ActionError error={error} />
    </div>
  );
}

interface Preview {
  matched: number;
  deadBefore: string;
}

/**
 * Preview first, then confirm. The replay uses the previewed `deadBefore`, so nothing
 * that died after the preview is moved. The count can still shrink before the
 * confirmation. Give this component a key made of the filter, so that a preview is
 * never confirmed against other filters.
 */
export function BulkReplay({ filter }: Readonly<{ filter: ReplayFilter }>) {
  const { run, pending, error, clearError } = useAction();
  const [preview, setPreview] = useState<Preview>();
  const [open, setOpen] = useState(false);
  const [outcome, setOutcome] = useState<{ replayed: number; hasMore: boolean }>();

  return (
    <div className="flex flex-col items-start gap-2">
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          disabled={pending}
          onClick={() => {
            setOutcome(undefined);
            run(
              () => previewReplay(filter),
              (data) => {
                setPreview(data);
                setOpen(data.matched > 0);
              },
            );
          }}
        >
          Preview bulk replay
        </Button>
        {outcome?.hasMore === true && (
          <Button
            variant="outline"
            onClick={() => {
              setOpen(true);
            }}
          >
            Replay the next batch
          </Button>
        )}
      </div>
      <ActionStatus
        message={
          outcome
            ? `Replayed ${deliveries(outcome.replayed)}.${outcome.hasMore ? ' More still match.' : ''}`
            : preview?.matched === 0
              ? 'No dead deliveries match.'
              : undefined
        }
      />
      {!open && <ActionError error={error} />}

      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          clearError();
          setOpen(next);
        }}
      >
        {preview && (
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Replay dead deliveries?</AlertDialogTitle>
              <AlertDialogDescription>
                {outcome
                  ? `The next batch of up to ${String(REPLAY_BATCH)} from the same preview is replayed, oldest death first.`
                  : `The preview found ${deliveries(preview.matched)}. Up to ${String(REPLAY_BATCH)} are replayed at once, oldest death first. Only those that had died by the preview are included.`}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <ActionError error={error} />
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <Button
                disabled={pending}
                onClick={() => {
                  run(
                    () => replayMatching(filter, preview.deadBefore),
                    (data) => {
                      setOutcome(data);
                      setOpen(false);
                    },
                  );
                }}
              >
                {outcome
                  ? 'Replay the next batch'
                  : `Replay ${deliveries(Math.min(preview.matched, REPLAY_BATCH))}`}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        )}
      </AlertDialog>
    </div>
  );
}
