/**
 * Per-environment config for the main process. Two profiles: development
 * (local backends) and production (the live, shared reporting-tool +
 * per-city backends). Resolution order:
 *   1. explicit GIS_APP_ENV env var ('development' | 'production')
 *   2. app.isPackaged (a built installer is always production)
 *   3. default to 'development' (plain `electron .` during development)
 * REPORT_API_URL can still be overridden directly, independent of env name,
 * for pointing at an ad-hoc backend without touching this file.
 */
const PROFILES = {
  development: {
    // reportApiUrl: 'https://report-api.capitalsolutionpointpvtltd.in',
    reportApiUrl: 'https://report-api.capitalsolutionpointpvtltd.in',
  },
  production: {
    reportApiUrl: 'https://report-api.capitalsolutionpointpvtltd.in',
  },
};

function resolveEnvName(app) {
  if (process.env.GIS_APP_ENV && PROFILES[process.env.GIS_APP_ENV]) {
    return process.env.GIS_APP_ENV;
  }
  return app.isPackaged ? 'production' : 'development';
}

function getConfig(app) {
  const envName = resolveEnvName(app);
  const profile = PROFILES[envName];
  return {
    env: envName,
    reportApiUrl: process.env.REPORT_API_URL || profile.reportApiUrl,
  };
}

module.exports = { getConfig, PROFILES };
