import React from 'react';
import { useTranslation } from 'react-i18next';
import type { ServerFormData } from '@/types';
import type { ServerType } from '../../utils/serverFormUi';
import {
  FieldLabel,
  FORM_CONTROL_CLASS,
  PasswordInput,
  SectionCard,
} from './FormPrimitives';
import { Switch } from '@/components/ui/ToggleGroup';

interface AuthSectionProps {
  formData: ServerFormData;
  setFormData: React.Dispatch<React.SetStateAction<ServerFormData>>;
  serverType: ServerType;
  isAdmin: boolean;
  onOAuthChange: <K extends keyof NonNullable<ServerFormData['oauth']>>(
    field: K,
    value: NonNullable<ServerFormData['oauth']>[K],
  ) => void;
  onFieldMutated: () => void;
}

export const AuthSection: React.FC<AuthSectionProps> = ({
  formData,
  setFormData,
  serverType,
  isAdmin,
  onOAuthChange,
  onFieldMutated,
}) => {
  const { t } = useTranslation();
  const specHttpScheme = formData.openapi?.specHttpScheme || 'basic';
  const authorizationParams = (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
      {(
        [
          ['access_type', 'accessType', ['offline', 'online']],
          ['prompt', 'prompt', ['consent', 'login', 'select_account', 'none']],
        ] as const
      ).map(([name, label, values]) => {
        const inputId = `oauth-authorization-${name}`;
        return (
          <div key={name}>
            <FieldLabel htmlFor={inputId}>{t(`server.oauth.${label}`)}</FieldLabel>
            <select
              id={inputId}
              className={FORM_CONTROL_CLASS}
              value={formData.oauth?.authorizationParams?.[name] ?? ''}
              onChange={(event) => {
                onFieldMutated();
                const params = { ...formData.oauth?.authorizationParams };
                if (event.target.value) params[name] = event.target.value;
                else delete params[name];
                onOAuthChange('authorizationParams', params);
              }}
            >
              <option value="">{t('server.oauth.providerDefault')}</option>
              {values.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </div>
        );
      })}
    </div>
  );

  if (serverType === 'openapi') {
    return (
      <div className="space-y-4">
        <SectionCard title={t('server.openapi.security')}>
          <div className="space-y-3">
            <div>
              <select
                id="openApiSecurityType"
                aria-label={t('server.openapi.security')}
                value={formData.openapi?.securityType || 'none'}
                onChange={(e) => {
                  onFieldMutated();
                  setFormData((prev) => ({
                    ...prev,
                    openapi: {
                      ...prev.openapi,
                      securityType: e.target.value as NonNullable<
                        ServerFormData['openapi']
                      >['securityType'],
                      url: prev.openapi?.url || '',
                    },
                  }));
                }}
                className={FORM_CONTROL_CLASS}
              >
                <option value="none">{t('server.openapi.securityNone')}</option>
                <option value="apiKey">{t('server.openapi.securityApiKey')}</option>
                <option value="http">{t('server.openapi.securityHttp')}</option>
                <option value="oauth2">{t('server.openapi.securityOAuth2')}</option>
                <option value="openIdConnect">{t('server.openapi.securityOpenIdConnect')}</option>
              </select>
            </div>

              {formData.openapi?.securityType === 'apiKey' && (
              <div
                className="rounded-lg p-3.5 space-y-3"
                style={{
                  border: '1px solid var(--hub-line)',
                  background: 'var(--hub-bg-2)',
                }}
              >
                <h4 className="text-xs font-semibold text-[var(--hub-ink)]">
                  {t('server.openapi.apiKeyConfig')}
                </h4>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div>
                    <FieldLabel htmlFor="openapi-apiKeyName">
                      {t('server.openapi.apiKeyName')}
                    </FieldLabel>
                    <input
                      id="openapi-apiKeyName"
                      type="text"
                      value={formData.openapi?.apiKeyName || ''}
                      onChange={(e) => {
                        onFieldMutated();
                        setFormData((prev) => ({
                          ...prev,
                          openapi: {
                            ...prev.openapi,
                            apiKeyName: e.target.value,
                            url: prev.openapi?.url || '',
                          },
                        }));
                      }}
                      className={FORM_CONTROL_CLASS}
                      placeholder="Authorization"
                    />
                  </div>
                  <div>
                    <FieldLabel htmlFor="openapi-apiKeyIn">
                      {t('server.openapi.apiKeyIn')}
                    </FieldLabel>
                    <select
                      id="openapi-apiKeyIn"
                      value={formData.openapi?.apiKeyIn || 'header'}
                      onChange={(e) => {
                        onFieldMutated();
                        setFormData((prev) => ({
                          ...prev,
                          openapi: {
                            ...prev.openapi,
                            apiKeyIn: e.target.value as 'header' | 'query' | 'cookie',
                            url: prev.openapi?.url || '',
                          },
                        }));
                      }}
                      className={FORM_CONTROL_CLASS}
                    >
                      <option value="header">{t('server.openapi.apiKeyInHeader')}</option>
                      <option value="query">{t('server.openapi.apiKeyInQuery')}</option>
                      <option value="cookie">{t('server.openapi.apiKeyInCookie')}</option>
                    </select>
                  </div>
                  <div>
                    <FieldLabel htmlFor="openapi-apiKeyValue">
                      {t('server.openapi.apiKeyValue')}
                    </FieldLabel>
                    <PasswordInput
                      id="openapi-apiKeyValue"
                      value={formData.openapi?.apiKeyValue || ''}
                      onChange={(e) => {
                        onFieldMutated();
                        setFormData((prev) => ({
                          ...prev,
                          openapi: {
                            ...prev.openapi,
                            apiKeyValue: e.target.value,
                            url: prev.openapi?.url || '',
                          },
                        }));
                      }}
                      placeholder="your-api-key"
                    />
                  </div>
                </div>
              </div>
            )}

            {formData.openapi?.securityType === 'http' && (
              <div
                className="rounded-lg p-3.5 space-y-3"
                style={{
                  border: '1px solid var(--hub-line)',
                  background: 'var(--hub-bg-2)',
                }}
              >
                <h4 className="text-xs font-semibold text-[var(--hub-ink)]">
                  {t('server.openapi.httpAuthConfig')}
                </h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <FieldLabel htmlFor="openapi-httpScheme">
                      {t('server.openapi.httpScheme')}
                    </FieldLabel>
                    <select
                      id="openapi-httpScheme"
                      value={formData.openapi?.httpScheme || 'bearer'}
                      onChange={(e) => {
                        onFieldMutated();
                        setFormData((prev) => ({
                          ...prev,
                          openapi: {
                            ...prev.openapi,
                            httpScheme: e.target.value as 'basic' | 'bearer' | 'digest',
                            url: prev.openapi?.url || '',
                          },
                        }));
                      }}
                      className={FORM_CONTROL_CLASS}
                    >
                      <option value="basic">{t('server.openapi.httpSchemeBasic')}</option>
                      <option value="bearer">{t('server.openapi.httpSchemeBearer')}</option>
                      <option value="digest">{t('server.openapi.httpSchemeDigest')}</option>
                    </select>
                  </div>
                  <div>
                    <FieldLabel htmlFor="openapi-httpCredentials">
                      {t('server.openapi.httpCredentials')}
                    </FieldLabel>
                    <PasswordInput
                      id="openapi-httpCredentials"
                      value={formData.openapi?.httpCredentials || ''}
                      onChange={(e) => {
                        onFieldMutated();
                        setFormData((prev) => ({
                          ...prev,
                          openapi: {
                            ...prev.openapi,
                            httpCredentials: e.target.value,
                            url: prev.openapi?.url || '',
                          },
                        }));
                      }}
                      placeholder={
                        formData.openapi?.httpScheme === 'basic'
                          ? 'user:password'
                          : 'bearer-token'
                      }
                    />
                    {formData.openapi?.httpScheme === 'basic' && (
                      <p className="text-xs text-[var(--hub-ink-3)] mt-1">
                        {t('server.openapi.httpCredentialsBasicHint')}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            )}

            {formData.openapi?.securityType === 'openIdConnect' && (
              <div
                className="rounded-lg p-3.5 space-y-3"
                style={{
                  border: '1px solid var(--hub-line)',
                  background: 'var(--hub-bg-2)',
                }}
              >
                <h4 className="text-xs font-semibold text-[var(--hub-ink)]">
                  {t('server.openapi.openIdConnectConfig')}
                </h4>
                <div className="grid grid-cols-1 gap-3">
                  <div>
                    <FieldLabel htmlFor="openapi-openIdConnectUrl">
                      {t('server.openapi.openIdConnectUrl')}
                    </FieldLabel>
                    <input
                      id="openapi-openIdConnectUrl"
                      type="url"
                      value={formData.openapi?.openIdConnectUrl || ''}
                      onChange={(e) => {
                        onFieldMutated();
                        setFormData((prev) => ({
                          ...prev,
                          openapi: {
                            ...prev.openapi,
                            openIdConnectUrl: e.target.value,
                            url: prev.openapi?.url || '',
                          },
                        }));
                      }}
                      className={`${FORM_CONTROL_CLASS} hub-mono`}
                      placeholder="https://example.com/.well-known/openid_configuration"
                    />
                  </div>
                  <div>
                    <FieldLabel htmlFor="openapi-openIdConnectToken">
                      {t('server.openapi.openIdConnectToken')}
                    </FieldLabel>
                    <PasswordInput
                      id="openapi-openIdConnectToken"
                      value={formData.openapi?.openIdConnectToken || ''}
                      onChange={(e) => {
                        onFieldMutated();
                        setFormData((prev) => ({
                          ...prev,
                          openapi: {
                            ...prev.openapi,
                            openIdConnectToken: e.target.value,
                            url: prev.openapi?.url || '',
                          },
                        }));
                      }}
                      placeholder="id-token"
                    />
                  </div>
                </div>
              </div>
            )}

            {formData.openapi?.securityType === 'oauth2' && (
              <div
                className="rounded-lg p-3.5 space-y-3"
                style={{
                  border: '1px solid var(--hub-line)',
                  background: 'var(--hub-bg-2)',
                }}
              >
                <h4 className="text-xs font-semibold text-[var(--hub-ink)]">
                  {t('server.openapi.oauth2Config')}
                </h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="md:col-span-2">
                    <FieldLabel htmlFor="openapi-oauth2TokenUrl">
                      {t('server.oauth.tokenEndpoint')}
                    </FieldLabel>
                    <input
                      id="openapi-oauth2TokenUrl"
                      type="url"
                      value={formData.openapi?.oauth2TokenUrl || ''}
                      onChange={(e) => {
                        onFieldMutated();
                        setFormData((prev) => ({
                          ...prev,
                          openapi: {
                            ...prev.openapi,
                            oauth2TokenUrl: e.target.value,
                            url: prev.openapi?.url || '',
                          },
                        }));
                      }}
                      className={`${FORM_CONTROL_CLASS} hub-mono`}
                      placeholder="https://example.com/oauth/token"
                    />
                  </div>
                  <div>
                    <FieldLabel htmlFor="openapi-oauth2ClientId">
                      {t('server.oauth.clientId')}
                    </FieldLabel>
                    <input
                      id="openapi-oauth2ClientId"
                      type="text"
                      value={formData.openapi?.oauth2ClientId || ''}
                      onChange={(e) => {
                        onFieldMutated();
                        setFormData((prev) => ({
                          ...prev,
                          openapi: {
                            ...prev.openapi,
                            oauth2ClientId: e.target.value,
                            url: prev.openapi?.url || '',
                          },
                        }));
                      }}
                      className={FORM_CONTROL_CLASS}
                    />
                  </div>
                  <div>
                    <FieldLabel htmlFor="openapi-oauth2ClientSecret">
                      {t('server.oauth.clientSecret')}
                    </FieldLabel>
                    <PasswordInput
                      id="openapi-oauth2ClientSecret"
                      value={formData.openapi?.oauth2ClientSecret || ''}
                      onChange={(e) => {
                        onFieldMutated();
                        setFormData((prev) => ({
                          ...prev,
                          openapi: {
                            ...prev.openapi,
                            oauth2ClientSecret: e.target.value,
                            url: prev.openapi?.url || '',
                          },
                        }));
                      }}
                    />
                  </div>
                  <div className="md:col-span-2">
                    <FieldLabel htmlFor="openapi-oauth2Token">
                      {t('server.openapi.oauth2Token')}
                    </FieldLabel>
                    <PasswordInput
                      id="openapi-oauth2Token"
                      value={formData.openapi?.oauth2Token || ''}
                      onChange={(e) => {
                        onFieldMutated();
                        setFormData((prev) => ({
                          ...prev,
                          openapi: {
                            ...prev.openapi,
                            oauth2Token: e.target.value,
                            url: prev.openapi?.url || '',
                          },
                        }));
                      }}
                      placeholder="access-token"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>
        </SectionCard>

        <SectionCard title={t('server.openapi.specSecurityTitle')}>
          <div className="space-y-3">
            <div>
              <FieldLabel htmlFor="openapi-specSecurityType">
                {t('server.openapi.security')}
              </FieldLabel>
              <select
                id="openapi-specSecurityType"
                value={formData.openapi?.specSecurityType ?? ''}
                onChange={(e) => {
                  onFieldMutated();
                  setFormData((prev) => ({
                    ...prev,
                    openapi: {
                      ...prev.openapi,
                      url: prev.openapi?.url || '',
                      specSecurityType: (e.target.value || undefined) as NonNullable<
                        ServerFormData['openapi']
                      >['specSecurityType'],
                    },
                  }));
                }}
                className={FORM_CONTROL_CLASS}
              >
                <option value="">{t('server.openapi.specSecurityInherit')}</option>
                <option value="none">{t('server.openapi.securityNone')}</option>
                <option value="http">{t('server.openapi.securityHttp')}</option>
                <option value="apiKey">{t('server.openapi.securityApiKey')}</option>
                <option value="oauth2">{t('server.openapi.securityOAuth2')}</option>
              </select>
            </div>

            {formData.openapi?.specSecurityType && formData.openapi.specSecurityType !== 'none' && (
              <div
                className="rounded-lg p-3.5 space-y-3"
                style={{
                  border: '1px solid var(--hub-line)',
                  background: 'var(--hub-bg-2)',
                }}
              >
                {formData.openapi?.specSecurityType === 'http' && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <FieldLabel htmlFor="openapi-specHttpScheme">
                        {t('server.openapi.httpScheme')}
                      </FieldLabel>
                      <select
                        id="openapi-specHttpScheme"
                        value={specHttpScheme}
                        onChange={(e) => {
                          onFieldMutated();
                          setFormData((prev) => ({
                            ...prev,
                            openapi: {
                              ...prev.openapi,
                              url: prev.openapi?.url || '',
                              specHttpScheme: e.target.value as 'basic' | 'bearer',
                            },
                          }));
                        }}
                        className={FORM_CONTROL_CLASS}
                      >
                        <option value="basic">{t('server.openapi.httpSchemeBasic')}</option>
                        <option value="bearer">{t('server.openapi.httpSchemeBearer')}</option>
                      </select>
                    </div>
                    <div>
                      <FieldLabel htmlFor="openapi-specHttpCredentials">
                        {t('server.openapi.httpCredentials')}
                      </FieldLabel>
                      <PasswordInput
                        id="openapi-specHttpCredentials"
                        value={formData.openapi?.specHttpCredentials || ''}
                        onChange={(e) => {
                          onFieldMutated();
                          setFormData((prev) => ({
                            ...prev,
                            openapi: {
                              ...prev.openapi,
                              url: prev.openapi?.url || '',
                              specHttpCredentials: e.target.value,
                            },
                          }));
                        }}
                        placeholder={
                          specHttpScheme === 'basic' ? 'user:password' : 'bearer-token'
                        }
                      />
                    </div>
                  </div>
                )}

                {formData.openapi?.specSecurityType === 'apiKey' && (
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <div>
                      <FieldLabel htmlFor="openapi-specApiKeyName">
                        {t('server.openapi.apiKeyName')}
                      </FieldLabel>
                      <input
                        id="openapi-specApiKeyName"
                        type="text"
                        value={formData.openapi?.specApiKeyName || ''}
                        onChange={(e) => {
                          onFieldMutated();
                          setFormData((prev) => ({
                            ...prev,
                            openapi: {
                              ...prev.openapi,
                              url: prev.openapi?.url || '',
                              specApiKeyName: e.target.value,
                            },
                          }));
                        }}
                        className={FORM_CONTROL_CLASS}
                        placeholder="X-API-Key"
                      />
                    </div>
                    <div>
                      <FieldLabel htmlFor="openapi-specApiKeyIn">
                        {t('server.openapi.apiKeyIn')}
                      </FieldLabel>
                      <select
                        id="openapi-specApiKeyIn"
                        value={formData.openapi?.specApiKeyIn || 'header'}
                        onChange={(e) => {
                          onFieldMutated();
                          setFormData((prev) => ({
                            ...prev,
                            openapi: {
                              ...prev.openapi,
                              url: prev.openapi?.url || '',
                              specApiKeyIn: e.target.value as 'header' | 'query' | 'cookie',
                            },
                          }));
                        }}
                        className={FORM_CONTROL_CLASS}
                      >
                        <option value="header">{t('server.openapi.apiKeyInHeader')}</option>
                        <option value="query">{t('server.openapi.apiKeyInQuery')}</option>
                        <option value="cookie">{t('server.openapi.apiKeyInCookie')}</option>
                      </select>
                    </div>
                    <div>
                      <FieldLabel htmlFor="openapi-specApiKeyValue">
                        {t('server.openapi.apiKeyValue')}
                      </FieldLabel>
                      <PasswordInput
                        id="openapi-specApiKeyValue"
                        value={formData.openapi?.specApiKeyValue || ''}
                        onChange={(e) => {
                          onFieldMutated();
                          setFormData((prev) => ({
                            ...prev,
                            openapi: {
                              ...prev.openapi,
                              url: prev.openapi?.url || '',
                              specApiKeyValue: e.target.value,
                            },
                          }));
                        }}
                      />
                    </div>
                  </div>
                )}

                {formData.openapi?.specSecurityType === 'oauth2' && (
                  <div>
                    <FieldLabel htmlFor="openapi-specOauth2Token">
                      {t('server.openapi.oauth2Token')}
                    </FieldLabel>
                    <PasswordInput
                      id="openapi-specOauth2Token"
                      value={formData.openapi?.specOauth2Token || ''}
                      onChange={(e) => {
                        onFieldMutated();
                        setFormData((prev) => ({
                          ...prev,
                          openapi: {
                            ...prev.openapi,
                            url: prev.openapi?.url || '',
                            specOauth2Token: e.target.value,
                          },
                        }));
                      }}
                      placeholder="access-token"
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        </SectionCard>

        <SectionCard title={t('server.openapi.passthroughHeaders')}>
          <div className="space-y-4">
            <div>
              <input
                id="openapi-passthroughHeaders"
                aria-label={t('server.openapi.passthroughHeaders')}
                type="text"
                value={formData.openapi?.passthroughHeaders || ''}
                onChange={(e) => {
                  onFieldMutated();
                  setFormData((prev) => ({
                    ...prev,
                    openapi: {
                      ...prev.openapi,
                      passthroughHeaders: e.target.value,
                      url: prev.openapi?.url || '',
                    },
                  }));
                }}
                className={`${FORM_CONTROL_CLASS} hub-mono`}
                placeholder="Authorization, X-API-Key, X-Custom-Header"
              />
              <p className="text-xs text-[var(--hub-ink-3)] mt-1">
                {t('server.openapi.passthroughHeadersHelp')}
              </p>
            </div>

          </div>
        </SectionCard>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <SectionCard
        title={t('server.oauth.sectionTitle')}
        description={t('server.oauth.sectionDescription')}
      >
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <FieldLabel htmlFor="oauth-clientId">{t('server.oauth.clientId')}</FieldLabel>
            <input
              id="oauth-clientId"
              type="text"
              value={formData.oauth?.clientId || ''}
              onChange={(e) => {
                onFieldMutated();
                onOAuthChange('clientId', e.target.value);
              }}
              className={FORM_CONTROL_CLASS}
              autoComplete="off"
            />
          </div>
          <div>
            <FieldLabel htmlFor="oauth-clientSecret">{t('server.oauth.clientSecret')}</FieldLabel>
            <PasswordInput
              id="oauth-clientSecret"
              value={formData.oauth?.clientSecret || ''}
              onChange={(e) => {
                onFieldMutated();
                onOAuthChange('clientSecret', e.target.value);
              }}
              autoComplete="off"
            />
          </div>
        </div>

        {(serverType === 'sse' || serverType === 'streamable-http') && authorizationParams}
        {(serverType === 'sse' || serverType === 'streamable-http') &&
          (isAdmin || formData.oauth?.allowInsecureTokenEndpoint) && (
            <div className="pt-3 border-t border-[var(--hub-line-2)]">
              <div className="flex items-start justify-between gap-4">
                <label
                  htmlFor="oauth-allowInsecureTokenEndpoint"
                  className="min-w-0 flex-1 cursor-pointer"
                >
                  <span className="text-[13px] font-medium text-[var(--hub-ink)] block">
                    {t('server.oauth.allowInsecureTokenEndpoint')}
                  </span>
                  <span className="text-xs text-amber-700 dark:text-amber-400 block mt-0.5">
                    {t('server.oauth.allowInsecureTokenEndpointHelp')}
                  </span>
                </label>
                <Switch
                  id="oauth-allowInsecureTokenEndpoint"
                  size="compact"
                  className="mt-0.5 shrink-0"
                  checked={formData.oauth?.allowInsecureTokenEndpoint === true}
                  disabled={!isAdmin}
                  onCheckedChange={(checked) => {
                    onFieldMutated();
                    onOAuthChange('allowInsecureTokenEndpoint', checked);
                  }}
                />
              </div>
            </div>
          )}
      </SectionCard>

      {(serverType === 'sse' || serverType === 'streamable-http') && (
        <SectionCard title={t('server.openapi.passthroughHeaders')}>
          <div>
            <input
              id="server-passthroughHeaders"
              aria-label={t('server.openapi.passthroughHeaders')}
              type="text"
              value={formData.passthroughHeaders || ''}
              onChange={(e) => {
                onFieldMutated();
                setFormData((prev) => ({
                  ...prev,
                  passthroughHeaders: e.target.value,
                }));
              }}
              className={`${FORM_CONTROL_CLASS} hub-mono`}
              placeholder="Authorization, X-Custom-User-Id"
            />
            <p className="text-xs text-[var(--hub-ink-3)] mt-1">
              {t('server.openapi.passthroughHeadersHelp')}
            </p>
          </div>
        </SectionCard>
      )}
    </div>
  );
};
