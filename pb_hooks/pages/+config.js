/**
 * PocketPages Configuration with Custom Auth Plugin
 */

/**
 * PocketPages configuration function.
 * @param {import('pocketpages').ConfigContext} api - The configuration context.
 * @returns {import('pocketpages').Config} The configuration object.
 */
module.exports = function (api) {
    return {
        plugins: [
            $filepath.join(__hooks, 'lib', 'js-sdk-plugin.js'),
            'pocketpages-plugin-ejs',
            $filepath.join(__hooks, 'lib', 'auth-plugin.js'),
        ],
        debug: false,
    }
}
