/** An error is announced at once. A success is announced when the reader is ready. */
export const ActionError = ({ error }: Readonly<{ error: string | undefined }>) =>
  error === undefined ? null : (
    <p role="alert" className="text-sm text-destructive">
      {error}
    </p>
  );

/** The live region stays in the page, so that text added to it is announced. */
export const ActionStatus = ({ message }: Readonly<{ message: string | undefined }>) => (
  <p role="status" className="text-sm">
    {message}
  </p>
);
