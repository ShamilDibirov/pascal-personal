import { headers } from 'next/headers'
import { PASCAL_LOCALE_HEADER, resolveUiLocale } from './ui-locale'
export async function requestLanguage() {
  return resolveUiLocale((await headers()).get(PASCAL_LOCALE_HEADER))
}
