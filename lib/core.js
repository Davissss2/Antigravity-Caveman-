'use strict';

// Backwards-compatible barrel re-exporting modular submodules.
// Hooks import individual submodules directly for minimal Node cold-start overhead.
module.exports = {
  ...require('./config'),
  ...require('./modes'),
  ...require('./transcript'),
  ...require('./quota'),
  ...require('./watchdog'),
  ...require('./compress'),
  ...require('./audit'),
  ...require('./savings'),
  ...require('./dashboard'),
  ...require('./snapshot'),
  ...require('./mcp')
};
