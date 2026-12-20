Noto Sans (Latin) and Noto Sans Malayalam, Regular and Bold, from the
`@fontsource/noto-sans` and `@fontsource/noto-sans-malayalam` packages.
Licensed under the SIL Open Font License 1.1 (https://openfontlicense.org).

Used only to render the invoice PDF (src/lib/payments/invoice.ts): the
Malayalam files also carry the ₹ glyph. Loaded from disk at runtime, so
next.config.ts lists this folder in `outputFileTracingIncludes`.
