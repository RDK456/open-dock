import { getLocales } from 'expo-localization';
import { Alert } from 'react-native';

import { pickLanguage, setLanguage, t, translateProps } from './translate';

/** Chooses the language: the one saved on this phone, or '' to follow Android. */
export function chooseLanguage(saved: string) {
  setLanguage(pickLanguage(saved, getLocales().map((locale) => locale.languageTag)));
}

// Every element is made by React's own runtime, so its text is translated there (see translate.ts).
type Make = (type: unknown, props: unknown, ...rest: unknown[]) => unknown;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const runtime = (__DEV__ ? require('react/jsx-dev-runtime') : require('react/jsx-runtime')) as Record<string, Make | undefined>;
for (const name of ['jsx', 'jsxs', 'jsxDEV']) {
  const make = runtime[name];
  if (make) runtime[name] = (type, props, ...rest) => make(type, translateProps(props), ...rest);
}

const alert = Alert.alert.bind(Alert);
Alert.alert = (title, message, buttons, options) => alert(t(title), message && t(message), buttons?.map((button) => ({ ...button, text: button.text && t(button.text) })), options);
