import { forwardRef, type FormEvent, useState } from 'react';

type WorkbenchComposerProps = {
  disabled: boolean;
  onSubmitPrompt: (prompt: string) => void;
};

const WorkbenchComposer = forwardRef<HTMLInputElement, WorkbenchComposerProps>(function WorkbenchComposer(
  { disabled, onSubmitPrompt },
  inputRef,
) {
  const [value, setValue] = useState('');

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const prompt = value.trim();
    if (!prompt || disabled) return;
    onSubmitPrompt(prompt);
    setValue('');
  }

  return (
    <form className="brain-workbench-composer" onSubmit={handleSubmit}>
      <input
        aria-label="Ask follow-up in Brain Workbench"
        aria-disabled={disabled}
        placeholder="Ask a follow-up or route this work"
        ref={inputRef}
        value={value}
        onChange={(event) => setValue(event.target.value)}
      />
      <button disabled={!value.trim() || disabled} type="submit">
        Ask
      </button>
    </form>
  );
});

export default WorkbenchComposer;
