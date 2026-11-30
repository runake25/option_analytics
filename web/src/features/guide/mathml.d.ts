// MathML Core elements for JSX. @types/react does not declare them yet; React DOM renders them in the
// MathML namespace when they sit under <math>. Only the elements and attributes the guide uses.
import type { DetailedHTMLProps, HTMLAttributes } from 'react';

type MathProps = DetailedHTMLProps<HTMLAttributes<HTMLElement>, HTMLElement> & {
  display?: 'block' | 'inline';
  mathvariant?: 'normal';
  stretchy?: 'true' | 'false';
  lspace?: string;
  rspace?: string;
  width?: string;
};

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      math: MathProps;
      mrow: MathProps;
      mi: MathProps;
      mn: MathProps;
      mo: MathProps;
      mtext: MathProps;
      mspace: MathProps;
      msup: MathProps;
      msub: MathProps;
      msubsup: MathProps;
      mfrac: MathProps;
      msqrt: MathProps;
      munderover: MathProps;
      munder: MathProps;
    }
  }
}
