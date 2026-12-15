/** Starts the six local demo sites and keeps them running, for trying the dashboard by hand. */
import { startMockSites } from './mock-sites';

startMockSites().then((sites) => {
  console.log('Demo sites running. Paste these into a new agent as sources:\n');
  for (const url of Object.values(sites.urls)) console.log(url);
  console.log(`\nMembers site session cookie: member_session = demo-member-token (site: ${sites.urls.members})`);
  const stop = () => sites.close().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
});
