// vite.config.ts points every element here, which is how the PC app gets translated (see translate.ts).
import { Fragment, jsx as plain, jsxs as plainList } from 'react/jsx-runtime';
import { translateProps } from './translate';

export { Fragment };
export const jsx: typeof plain = (type, props, key) => plain(type, translateProps(props), key);
export const jsxs: typeof plainList = (type, props, key) => plainList(type, translateProps(props), key);
