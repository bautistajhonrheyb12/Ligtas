import { formatLocalDigits, toStoredMobile } from '../lib/phone.js'

// A mobile number field with +63 already filled in, so people enter only the
// 10 digits, shown grouped as 917 123 4567. `value` and `onChange` use the
// saved form, e.g. +639171234567.
export function PhoneInput({ value, onChange, class: className = 'phone-field', title, ...inputProps }) {
  return <div class={className}>
    <span class="phone-prefix" aria-hidden="true">+63</span>
    <input
      autoComplete="tel-national"
      {...inputProps}
      class="phone-input"
      type="tel"
      inputMode="numeric"
      pattern="9[0-9]{2} ?[0-9]{3} ?[0-9]{4}"
      title={title}
      placeholder="917 123 4567"
      value={formatLocalDigits(value)}
      onInput={(event) => {
        // Written back straight away: typing a lone 0 leaves the saved value
        // unchanged, so there would be no re-render to remove it.
        const input = event.currentTarget
        const raw = input.value
        const formatted = formatLocalDigits(raw)
        if (raw !== formatted) {
          const afterCaret = raw.slice(input.selectionStart ?? raw.length).replace(/\D/g, '').length
          input.value = formatted
          let caret = formatted.length
          let remaining = afterCaret
          while (caret > 0 && remaining > 0) {
            caret -= 1
            if (formatted[caret] !== ' ') remaining -= 1
          }
          input.setSelectionRange(caret, caret)
        }
        onChange(toStoredMobile(raw))
      }}
    />
  </div>
}
