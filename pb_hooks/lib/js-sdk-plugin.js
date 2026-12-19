/**
 * PocketPages JS SDK Plugin wrapper compatible with both CJS and ESM
 * resolution of `pocketbase-js-sdk-jsvm` in PocketBase / PocketHost.
 */

const pbMod = require('pocketbase-js-sdk-jsvm');
const Client =
    typeof pbMod === 'function'
        ? pbMod
        : typeof pbMod?.default === 'function'
          ? pbMod.default
          : pbMod?.default?.default;

/**
 * Factory for the PocketPages JS SDK plugin.
 * @param {import('pocketpages').PluginConfig} config - The plugin configuration.
 * @param {object} [extra] - Extra plugin options.
 * @returns {import('pocketpages').Plugin} The js-sdk plugin instance.
 */
const jsSdkPluginFactory = (config, extra) => {
    const { globalApi } = config;
    const { dbg } = globalApi;

    const newClient = (host, auth, authToken) => {
        const pb = new Client(host);
        if (auth) {
            dbg('auth', typeof auth, auth);
            const token = authToken ?? auth.newAuthToken();
            pb.authStore.save(token, JSON.parse(JSON.stringify(auth)));
            dbg(`created new PocketBase client for ${host} with saved auth: ${auth.id} ${token}`);
        } else {
            dbg(`created new PocketBase client for ${host}`);
        }
        return pb;
    };

    const pbCache = new Map();
    globalApi.pb = (options) => {
        const host = options?.host ?? extra?.host ?? 'http://localhost:8090';
        const auth = options?.auth ?? options?.request?.auth;
        const authToken = options?.request?.authToken;
        const key = `${host}-${auth?.id}`;
        if (pbCache.has(key)) return pbCache.get(key);
        dbg(`creating new pb client for ${key}`);
        const pb = newClient(host, auth, authToken);
        pbCache.set(key, pb);
        return pb;
    };

    return { name: 'js-sdk' };
};

module.exports = jsSdkPluginFactory;
