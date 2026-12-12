/* The demo page: the camera's own web app (app.js) driving a simulated camera (sim.js). */
document.addEventListener('DOMContentLoaded', function () {
  'use strict';
  var sim = PixelbratSim.create();
  PixelbratApp.mount('#app', { sim: sim, embedded: true, logo: 'img/logo.svg' });
  window.pixelbratSim = sim;   // for the curious: pixelbratSim.cli('help') in the browser console
});
