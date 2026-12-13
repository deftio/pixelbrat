// Stands in for the npm package "atob-lite", which esptool-js imports: the browser has atob() built in.
export default function atob(s) { return window.atob(s); }
