/*
  The core Quantity of an item: how many identical units, kept together, one record stands for. Every
  item has one, 1 by default. The upper bound keeps every value, and any realistic sum of them, an exact
  integer in JavaScript, JSON, and SQLite alike.
*/
export const DEFAULT_ITEM_QUANTITY = 1;
export const MAX_ITEM_QUANTITY = 1000000;

// Only a real integer is a quantity: a numeric string, a fraction, or a boolean never is.
export const isItemQuantity = value => Number.isInteger(value) && value >= 1 && value <= MAX_ITEM_QUANTITY;
