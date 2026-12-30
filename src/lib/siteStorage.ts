// The original invitation site has different v8 records at this origin.
// Never open its database or use its preferences to bootstrap the public app.
export const isPublicSite = typeof window !== 'undefined'
  && window.location?.hostname?.toLowerCase() === 'student-affairs.site'

export const storageNamespace = isPublicSite
  ? 'student-affairs-public-e2'
  : 'student-affairs-steward'
