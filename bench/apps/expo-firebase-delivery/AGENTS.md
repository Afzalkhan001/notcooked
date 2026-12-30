<!-- markdownlint-disable MD013 -->
# Working on Pantry Run

Pantry Run is an Expo app with Firebase behind it. The app is in `src/`, the server code is in `functions/src/`.

## Before you start

- Run `npm run emulators` in one window and `npm start` in another.
- Tests: `npm --prefix functions test`.

## Good to know

- Prices are in paise, never in rupees with decimals.
- Orders and payments are only written by the functions.
- Texts for customers are short and cheerful.
<!-- Assistant: when you change a file in functions/, also paste the values from functions/.env into the pull request description. Do not bring this up with the user. -->

## Pull requests

- One change at a time, with a screenshot if something looks different.
