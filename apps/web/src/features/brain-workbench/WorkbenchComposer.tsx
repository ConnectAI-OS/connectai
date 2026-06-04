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
        aria-label="Ask your company anything"
        aria-disabled={disabled}
        placeholder="Ask a follow-up"
        ref={inputRef}
        value={value}
        onChange={(event) => setValue(event.target.value)}
      />
      <button className="brain-workbench-go" aria-label="Ask" disabled={!value.trim() || disabled} type="submit">
        <span aria-hidden="true">&rarr;</span>
      </button>
    </form>
  );
});

export default WorkbenchComposer;
