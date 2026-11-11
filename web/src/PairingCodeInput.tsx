import { formatCode, normalizeCode } from "./protocol";

export function PairingCodeInput({
  value,
  onChange,
  disabled,
  error,
}: {
  error?: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  return (
    <div className="code-field">
      <input
        id="peer-code"
        aria-label="Your other device's code"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? "peer-code-error" : undefined}
        value={value}
        onChange={(event) => {
          const input = event.currentTarget;
          const position = input.selectionStart ?? input.value.length;
          const charactersBeforeCursor = normalizeCode(
            input.value.slice(0, position),
          ).length;
          const code = normalizeCode(input.value);
          const formatted = code.length > 5 ? formatCode(code) : code;
          const cursor =
            charactersBeforeCursor + (charactersBeforeCursor > 5 ? 1 : 0);
          // Update the DOM before React commits the same value, retaining the edit position.
          input.value = formatted;
          input.setSelectionRange(cursor, cursor);
          onChange(formatted);
        }}
        onKeyDown={(event) => {
          const input = event.currentTarget;
          const position = input.selectionStart;
          if (
            position === null ||
            position !== input.selectionEnd ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey
          )
            return;
          // Delete code characters, not the separator that formatting will restore.
          if (event.key === "Backspace" && input.value[position - 1] === "-") {
            input.setSelectionRange(position - 1, position - 1);
          } else if (event.key === "Delete" && input.value[position] === "-") {
            input.setSelectionRange(position + 1, position + 1);
          }
        }}
        placeholder="XXXXX-XXXXX"
        maxLength={16}
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        disabled={disabled}
      />
      {error && (
        <p className="code-error" id="peer-code-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
