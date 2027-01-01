interface ImportMetaEnv {
  readonly VITE_COGNITO_POOL_ID: string;
  readonly VITE_COGNITO_CLIENT_ID: string;
}

declare const __SITE__: {
  apiUrl: string;
  postersUrl: string;
  newsletterUrl: string;
  newsletterKey: string;
};
