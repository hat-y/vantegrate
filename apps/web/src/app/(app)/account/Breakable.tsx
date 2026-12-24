import React from 'react';

/** An email or an address that may have to wrap: it breaks after «@», «.» or «:», never mid word. */
export function Breakable({ text }: { text: string }) {
  return text.split(/(?<=[@.:])/).map((piece, index) => (
    <React.Fragment key={index}>
      {index ? <wbr /> : null}
      {piece}
    </React.Fragment>
  ));
}
