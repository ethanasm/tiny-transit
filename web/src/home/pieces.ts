// Parts that the home's planned trips, saved commutes and trips under way are made of. Their looks are in pieces.css.
import { type Icon, esc, icon } from "./html";
import "./pieces.css";

/** Names a button and says what it does when pressed: the id and type that its tag needs. */
export type Act = (id: string, press: () => void) => string;

/** A row that leads somewhere. */
export const more = (act: Act, id: string, label: string, mark: Icon, press: () => void, sub = "") =>
  `<button class="h-more" ${act(id, press)}>${icon(mark, 21)}<span>${esc(label)}${sub && `<small>${esc(sub)}</small>`}</span>${icon("chevron", 16)}</button>`;

/** The one thing to do. */
export const primary = (act: Act, id: string, label: string, press: () => void, mark?: Icon) =>
  `<button class="h-do" ${act(id, press)}>${esc(label)}${mark ? icon(mark, 19) : ""}</button>`;

/** A field. The page sets what it holds, as `put` leaves that alone. */
export const field = (id: string, label: string, placeholder = "") =>
  `<div class="h-field" id="${id}-field"><label for="${id}">${esc(label)}</label><input type="text" id="${id}" autocomplete="off" spellcheck="false" enterkeyhint="search" placeholder="${esc(placeholder)}"></div>`;

/** Two or more to choose from, one of them pressed. */
export const segments = (act: Act, label: string, items: { id: string; text: string; on: boolean; press: () => void }[]) =>
  `<div class="h-times" role="group" aria-label="${esc(label)}">${items.map(({ id, text, on, press }) => `<button ${act(id, press)} aria-pressed="${on}">${esc(text)}</button>`).join("")}</div>`;
