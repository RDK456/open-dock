import { Fragment, jsxDEV as plain } from 'react/jsx-dev-runtime';
import { translateProps } from './translate';

export { Fragment };
export const jsxDEV: typeof plain = (type, props, ...rest) => plain(type, translateProps(props), ...rest);
