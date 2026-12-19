/**
 * Custom PocketPages Auth Plugin
 */

/**
 * Safely parses a JSON string.
 * @param {string} value - The JSON string to parse.
 * @returns {any} The parsed value or the original value if parsing fails.
 */
const safeParseJson = (value) => {
    if (!value) return value;
    try {
        return JSON.parse(value);
    } catch {
        return value;
    }
};

/**
 * Converts a GoJA object to a plain JS object.
 * @param {any} value - The value to convert.
 * @returns {any} The plain object.
 */
const toPlainObject = (value) => {
    if (typeof value === "object" && value !== null) {
        return JSON.parse(JSON.stringify(value));
    }
    return value;
};

/**
 * Factory for the custom authentication plugin.
 * @param {import('pocketpages').PluginConfig} config - The plugin configuration.
 * @returns {import('pocketpages').Plugin} The auth plugin instance.
 */
const authPlugin = (config) => {
    const { globalApi } = config;
    const { dbg, info } = globalApi;

    // Global API methods for user management
    globalApi.createUser = (email, password, options) => {
        if (!email.trim()) throw new Error("Email is required");
        if (!password.trim()) throw new Error("Password is required");
        const pb = globalApi.pb();
        const user = pb.collection(options?.collection ?? "users").create({
            email,
            password,
            passwordConfirm: password
        });
        dbg(`created user: ${user.id}`);
        if (options?.sendVerificationEmail === undefined || options.sendVerificationEmail) {
            globalApi.requestVerification(email, options);
        }
        return user;
    };

    globalApi.createAnonymousUser = (options) => {
        const email = `anonymous-${$security.randomStringWithAlphabet(10, "123456789")}@example.com`;
        return {
            email,
            ...globalApi.createPasswordlessUser(email, {
                ...options,
                sendVerificationEmail: false
            })
        };
    };

    globalApi.createPasswordlessUser = (email, options) => {
        const password = $security.randomStringWithAlphabet(40, "123456789");
        dbg(`created passwordless user: ${email}:${password}`);
        return {
            password,
            user: globalApi.createUser(email, password, options)
        };
    };

    globalApi.requestVerification = (email, options) => {
        const pb = globalApi.pb();
        pb.collection(options?.collection ?? "users").requestVerification(email);
    };

    globalApi.confirmVerification = (token, options) => {
        const pb = globalApi.pb();
        pb.collection(options?.collection ?? "users").confirmVerification(token);
    };

    globalApi.requestOTP = (email, options) => {
        const pb = globalApi.pb();
        try {
            globalApi.createPasswordlessUser(email, {
                sendVerificationEmail: false,
                ...options
            });
        } catch (e) { }
        const res = pb.collection(options?.collection ?? "users").requestOTP(email);
        return res;
    };

    return {
        name: "auth",

        onRequest: ({ request, response }) => {
            const { auth } = request;
            if (auth) {
                dbg(`skipping cookie auth because auth record already set: ${auth.id}`);
                return;
            }

            // Check for auth cookie
            const cookieRecordAuth = safeParseJson(request.cookies("pb_auth"));
            if (typeof cookieRecordAuth !== "object") {
                dbg(`invalid auth cookie found in cookie: ${cookieRecordAuth}`);
                response.cookie("pb_auth", "");
                return;
            }

            if (cookieRecordAuth?.token) {
                try {
                    const validAuthRecord = $app.findAuthRecordByToken(cookieRecordAuth.token);
                    if (!validAuthRecord) {
                        dbg(`invalid auth token found in cookie: ${cookieRecordAuth.token}`);
                        response.cookie("pb_auth", "");
                        return;
                    }
                    $apis.enrichRecord(request.event, validAuthRecord);
                    request.auth = validAuthRecord;
                    request.authToken = cookieRecordAuth.token;
                } catch (e) {
                    dbg(`error fetching auth record: ${e}`);
                }
            }
        },

        onExtendContextApi: ({ api }) => {
            const pb = () => api.pb({ request: api.request });

            api.registerWithPassword = (email, password, options) => {
                api.createUser(email, password, options);
                const authData = api.signInWithPassword(email, password, options);
                return authData;
            };

            api.signInWithPassword = (email, password, options) => {
                const authData = pb().collection(options?.collection ?? "users").authWithPassword(email, password);
                api.signIn(authData);
                return authData;
            };

            api.signInAnonymously = (options) => {
                const { user, email, password } = api.createAnonymousUser();
                const authData = api.signInWithPassword(email, password, options);
                return authData;
            };

            api.signInWithOTP = (otpId, password, options) => {
                const authData = pb().collection(options?.collection ?? "users").authWithOTP(otpId, password.toString());
                api.signIn(authData);
                return authData;
            };

            api.requestOAuth2Login = (providerName, options) => {
                const collectionName = options?.collection ?? "users";
                const collection = $app.findCollectionByNameOrId(collectionName);
                if (!collection || !collection.oauth2 || !collection.oauth2.enabled) {
                    throw new Error(`OAuth2 is not enabled for collection ${collectionName}`);
                }

                const providers = collection.oauth2.providers || [];
                const providerConfig = providers.find((p) => p.name === providerName);
                if (!providerConfig) throw new Error(`Provider ${providerName} not found`);

                // Ensure appURL has protocol and no trailing slash
                let appURL = ($app.settings().meta.appURL || '').trim().replace(/\/+$/, '');
                if (appURL && !appURL.startsWith('http://') && !appURL.startsWith('https://')) {
                    appURL = 'https://' + appURL;
                }
                if (!appURL) {
                    const req = api.request?.event?.request;
                    if (req && req.host) {
                        const rawProto =
                            typeof req.header?.get === 'function'
                                ? (req.header.get('X-Forwarded-Proto') || '').split(',')[0].trim()
                                : '';
                        const isLocal = req.host.startsWith('localhost') || req.host.startsWith('127.0.0.1');
                        appURL = `${rawProto || (req.tls || !isLocal ? 'https' : 'http')}://${req.host}`;
                    } else {
                        appURL = 'http://localhost:8090';
                    }
                }
                const redirectUrl = `${appURL}${options?.redirectPath ?? "/auth/oauth/confirm"}`;

                const state = $security.randomString(30);
                const provider = providerConfig.initProvider();
                provider.setRedirectURL(redirectUrl);
                const authUrl = provider.buildAuthURL(state);

                // Store OAuth state in cookie
                api.response.cookie(options?.cookieName ?? "pp_oauth_state", {
                    name: providerName,
                    state,
                    codeChallenge: '',
                    codeVerifier: '',
                    redirectUrl
                });

                if (options?.autoRedirect ?? true) {
                    api.response.redirect(authUrl);
                }
                return authUrl;
            };

            api.signInWithOAuth2 = (state, code, options, _storedProviderInfo) => {
                const storedProvider = _storedProviderInfo ?? safeParseJson(api.request.cookies(options?.cookieName ?? "pp_oauth_state"));
                if (!storedProvider) throw new Error("No stored provider info found");
                if (storedProvider.state !== state) throw new Error("State parameters don't match.");

                const collectionName = options?.collection ?? "users";
                const collection = $app.findCollectionByNameOrId(collectionName);
                const providers = collection.oauth2?.providers || [];
                const providerConfig = providers.find((p) => p.name === storedProvider.name);
                if (!providerConfig) throw new Error(`Provider ${storedProvider.name} not found`);

                const provider = providerConfig.initProvider();
                provider.setRedirectURL(storedProvider.redirectUrl);
                const oauthToken = provider.fetchToken(code);
                const oauth2User = provider.fetchAuthUser(oauthToken);

                let record = null;
                let externalAuth = null;

                // 1. Look up existing external auth link
                try {
                    externalAuth = $app.findFirstExternalAuthByExpr(
                        $dbx.hashExp({
                            collectionRef: collection.id,
                            provider: storedProvider.name,
                            providerId: oauth2User.id
                        })
                    );
                    if (externalAuth) {
                        record = $app.findRecordById(collection.id, externalAuth.recordRef());
                    }
                } catch (e) {
                    // Not linked yet
                }

                // 2. Fall back to matching existing user by verified email
                if (!record && oauth2User.email) {
                    try {
                        record = $app.findAuthRecordByEmail(collection.id, oauth2User.email);
                    } catch (e) {
                        // No existing user with this email
                    }
                }

                // 3. Create new auth record if needed
                if (!record) {
                    record = new Record(collection);
                    if (oauth2User.email) {
                        record.setEmail(oauth2User.email);
                        record.setVerified(true);
                    }
                    record.setEmailVisibility(false);
                    record.setRandomPassword();
                    const mapped = collection.oauth2?.mappedFields;
                    if (mapped?.name && oauth2User.name) {
                        record.set(mapped.name, oauth2User.name);
                    }
                    if (mapped?.username && oauth2User.username) {
                        record.set(mapped.username, oauth2User.username);
                    }
                    $app.save(record);
                }

                // 4. Link external auth if not already linked
                if (!externalAuth) {
                    const extAuthCollection = $app.findCollectionByNameOrId("_externalAuths");
                    const newExtAuth = new Record(extAuthCollection);
                    newExtAuth.set("collectionRef", collection.id);
                    newExtAuth.set("recordRef", record.id);
                    newExtAuth.set("provider", storedProvider.name);
                    newExtAuth.set("providerId", oauth2User.id);
                    $app.save(newExtAuth);
                }

                const authData = {
                    record,
                    token: record.newAuthToken()
                };
                api.signIn(authData);
                return authData;
            };

            api.signOut = () => {
                api.response.cookie("pb_auth", "");
            };

            api.signIn = (authData) => {
                const { record, token } = authData;
                if (!record) throw new Error("No auth record found");
                dbg(`signing in with token and saving to pb_auth cookie: ${record.id} ${token}`);
                api.response.cookie("pb_auth", {
                    token,
                    record: toPlainObject(record)
                });
            };
        }
    };
};

module.exports = authPlugin;
