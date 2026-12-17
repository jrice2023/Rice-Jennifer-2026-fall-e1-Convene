// Tells Convex to trust the sign-in tokens issued by Convex Auth.
export default {
  providers: [
    {
      domain: process.env.CONVEX_SITE_URL,
      applicationID: "convex",
    },
  ],
};
