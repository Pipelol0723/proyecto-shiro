/**
 * Orb — barrido de las 9 emociones + estados (speaking / thinking / listening).
 * Cada export = una card. El color sale de las variables de emoción del tema
 * «Shiro», que hoy valen todas el blanco firma (la emoción será intensidad).
 */
import * as React from 'react';
import { Orb } from '@proyecto-shiro/desktop';
import { Stage } from './_stage';

export function Neutral(): JSX.Element {
  return (
    <Stage>
      <Orb emotion="neutral" size={150} />
    </Stage>
  );
}

export function Divertida(): JSX.Element {
  return (
    <Stage>
      <Orb emotion="divertida" speaking size={150} />
    </Stage>
  );
}

export function Pensativa(): JSX.Element {
  return (
    <Stage>
      <Orb emotion="pensativa" thinking size={150} />
    </Stage>
  );
}

export function Molesta(): JSX.Element {
  return (
    <Stage>
      <Orb emotion="molesta" size={150} />
    </Stage>
  );
}

export function Vulnerable(): JSX.Element {
  return (
    <Stage>
      <Orb emotion="vulnerable" listening size={150} />
    </Stage>
  );
}

export function Sorprendida(): JSX.Element {
  return (
    <Stage>
      <Orb emotion="sorprendida" size={150} />
    </Stage>
  );
}

export function Feliz(): JSX.Element {
  return (
    <Stage>
      <Orb emotion="feliz" speaking size={150} />
    </Stage>
  );
}

export function Avergonzada(): JSX.Element {
  return (
    <Stage>
      <Orb emotion="avergonzada" size={150} />
    </Stage>
  );
}

export function Somnolienta(): JSX.Element {
  return (
    <Stage>
      <Orb emotion="somnolienta" size={150} />
    </Stage>
  );
}
