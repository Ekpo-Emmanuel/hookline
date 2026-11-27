'use client';

/**
 * The creation forms. Each says method="post": if one were submitted before React had
 * loaded, the browser's default GET would put a secret into the address.
 */
import { PROVIDERS } from '@hookline/shared/values';
import { type SubmitEvent, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import type { Choice } from '@/components/filter-form';
import {
  createApiKey,
  createDestination,
  createRoute,
  createSource,
  setSigningSecret,
} from '@/lib/actions';
import { ActionError, ActionStatus } from './messages';
import { SecretOnce } from './secret-once';
import { useAction } from './use-action';

function Labelled({ label, children }: Readonly<{ label: string; children: React.ReactNode }>) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-xs font-medium">
      {label}
      {children}
    </label>
  );
}

function Form({
  title,
  onSubmit,
  children,
}: Readonly<{
  title: string;
  onSubmit: (values: (name: string) => string, form: HTMLFormElement) => void;
  children: React.ReactNode;
}>) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="rounded-md border p-4">
      <h2 id={id} className="mb-3 text-sm font-medium">
        {title}
      </h2>
      <form
        method="post"
        aria-labelledby={id}
        className="flex flex-wrap items-end gap-3"
        onSubmit={(event: SubmitEvent<HTMLFormElement>) => {
          event.preventDefault();
          const form = event.currentTarget;
          const data = new FormData(form);
          onSubmit((name) => {
            const value = data.get(name);
            return typeof value === 'string' ? value : '';
          }, form);
        }}
      >
        {children}
      </form>
    </section>
  );
}

const SecretInput = ({ name, required }: Readonly<{ name: string; required?: boolean }>) => (
  <Input
    type="password"
    name={name}
    required={required}
    maxLength={500}
    autoComplete="off"
    spellCheck={false}
  />
);

export function CreateApiKey() {
  const { run, pending, error } = useAction();
  const [created, setCreated] = useState<{ name: string; key: string }>();

  return (
    <div className="flex flex-col gap-3">
      <Form
        title="New API key"
        onSubmit={(value, form) => {
          run(
            () => createApiKey({ name: value('name') }),
            (data) => {
              form.reset();
              setCreated(data);
            },
          );
        }}
      >
        <Labelled label="Name">
          <Input name="name" required maxLength={200} />
        </Labelled>
        {/* Off while a key is on screen, so that it cannot be replaced unseen. */}
        <Button type="submit" disabled={pending || created !== undefined}>
          Create key
        </Button>
      </Form>
      <p className="text-xs text-muted-foreground">
        A key lets a program use the API for this workspace. It does not expire, and it can do
        everything here except create or revoke keys.
      </p>
      <ActionError error={error} />
      {created && (
        <SecretOnce
          title={`API key ${created.name}`}
          label="API key"
          value={created.key}
          onDone={() => {
            setCreated(undefined);
          }}
        />
      )}
    </div>
  );
}

export function CreateSource() {
  const { run, pending, error } = useAction();
  const [created, setCreated] = useState<{ name: string; ingestUrl: string }>();

  return (
    <div className="flex flex-col gap-3">
      <Form
        title="New source"
        onSubmit={(value, form) => {
          const secret = value('signingSecret');
          run(
            () =>
              createSource({
                name: value('name'),
                provider: value('provider') === 'stripe' ? 'stripe' : 'github',
                ...(secret === '' ? {} : { signingSecret: secret }),
              }),
            (data) => {
              form.reset();
              setCreated(data);
            },
          );
        }}
      >
        <Labelled label="Name">
          <Input name="name" required maxLength={200} />
        </Labelled>
        <Labelled label="Provider">
          <NativeSelect name="provider" defaultValue="github">
            {PROVIDERS.map((provider) => (
              <NativeSelectOption key={provider} value={provider}>
                {provider}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Labelled>
        <Labelled label="Signing secret (optional)">
          <SecretInput name="signingSecret" />
        </Labelled>
        {/* Off while a value is on screen, so that it cannot be replaced unseen. */}
        <Button type="submit" disabled={pending || created !== undefined}>
          Create source
        </Button>
      </Form>
      <p className="text-xs text-muted-foreground">
        Stripe issues its secret only after you register the ingest URL: create the source first,
        then set the secret below. Until then its webhooks are refused.
      </p>
      <ActionError error={error} />
      {created && (
        <SecretOnce
          title={`Ingest URL of ${created.name}`}
          label="Ingest URL"
          value={created.ingestUrl}
          onDone={() => {
            setCreated(undefined);
          }}
        />
      )}
    </div>
  );
}

export function CreateDestination() {
  const { run, pending, error } = useAction();
  const [created, setCreated] = useState<{ name: string; signingSecret: string }>();

  return (
    <div className="flex flex-col gap-3">
      <Form
        title="New destination"
        onSubmit={(value, form) => {
          run(
            () => createDestination({ name: value('name'), url: value('url') }),
            (data) => {
              form.reset();
              setCreated(data);
            },
          );
        }}
      >
        <Labelled label="Name">
          <Input name="name" required maxLength={200} />
        </Labelled>
        <Labelled label="URL">
          <Input type="url" name="url" required className="w-72 max-w-full" />
        </Labelled>
        <Button type="submit" disabled={pending || created !== undefined}>
          Create destination
        </Button>
      </Form>
      <ActionError error={error} />
      {created && (
        <SecretOnce
          title={`Signing secret of ${created.name}`}
          label="Signing secret"
          value={created.signingSecret}
          onDone={() => {
            setCreated(undefined);
          }}
        />
      )}
    </div>
  );
}

function Pick({ name, choices }: Readonly<{ name: string; choices: Choice[] }>) {
  return (
    <NativeSelect name={name} required defaultValue="" className="max-w-56">
      <NativeSelectOption value="" disabled>
        Choose
      </NativeSelectOption>
      {choices.map((choice) => (
        <NativeSelectOption key={choice.value} value={choice.value}>
          {choice.label}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}

export function SetSigningSecret({ sources }: Readonly<{ sources: Choice[] }>) {
  const { run, pending, error } = useAction();
  const [done, setDone] = useState(false);

  return (
    <div className="flex flex-col gap-2">
      <Form
        title="Set a source’s signing secret"
        onSubmit={(value, form) => {
          setDone(false);
          run(
            () => setSigningSecret(value('sourceId'), value('secret')),
            () => {
              form.reset();
              setDone(true);
            },
          );
        }}
      >
        <Labelled label="Source">
          <Pick name="sourceId" choices={sources} />
        </Labelled>
        <Labelled label="New signing secret">
          <SecretInput name="secret" required />
        </Labelled>
        <Button type="submit" disabled={pending}>
          Set secret
        </Button>
      </Form>
      <ActionStatus message={done ? 'The signing secret is set.' : undefined} />
      <ActionError error={error} />
    </div>
  );
}

export function CreateRoute({
  sources,
  destinations,
}: Readonly<{ sources: Choice[]; destinations: Choice[] }>) {
  const { run, pending, error } = useAction();
  const [done, setDone] = useState(false);

  return (
    <div className="flex flex-col gap-2">
      <Form
        title="New route"
        onSubmit={(value, form) => {
          setDone(false);
          run(
            () =>
              createRoute({
                sourceId: value('sourceId'),
                destinationId: value('destinationId'),
              }),
            () => {
              form.reset();
              setDone(true);
            },
          );
        }}
      >
        <Labelled label="From source">
          <Pick name="sourceId" choices={sources} />
        </Labelled>
        <Labelled label="To destination">
          <Pick name="destinationId" choices={destinations} />
        </Labelled>
        <Button type="submit" disabled={pending}>
          Create route
        </Button>
      </Form>
      <ActionStatus
        message={
          done ? 'The route is created. It applies to events received from now on.' : undefined
        }
      />
      <ActionError error={error} />
    </div>
  );
}
