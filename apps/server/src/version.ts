/** Set at image build time via the APP_VERSION env var (falls back to "dev"). */
export const APP_VERSION = process.env.APP_VERSION || 'dev';
