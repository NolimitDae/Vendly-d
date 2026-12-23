const path = require('path');
const { getSentryExpoConfig } = require('@sentry/react-native/metro');

// Expo's default config plus Debug IDs on the bundle and its source maps, so Sentry can show readable
// stack traces (the maps are uploaded during App Store builds; see the Sentry plugin in app.json)
const config = getSentryExpoConfig(__dirname);

// Stripe's and the maps' native modules can't bundle for web; swap in stubs so screens can be previewed in a browser.
const WEB_STUBS = { '@stripe/stripe-react-native': 'stripe.js', 'react-native-maps': 'maps.js' };
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (platform === 'web' && WEB_STUBS[moduleName]) {
    return { type: 'sourceFile', filePath: path.join(__dirname, 'web-stubs', WEB_STUBS[moduleName]) };
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
