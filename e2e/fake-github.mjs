/**
 * For the browser tests only. Preloaded into the dashboard's server with `--import`, it
 * answers the three requests that signing in makes to GitHub. Everything else goes to
 * the network as usual. Nothing in the application can turn this on.
 */
import { PEOPLE } from './people.mjs';

const network = globalThis.fetch;

globalThis.fetch = async (input, init) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url === 'https://github.com/login/oauth/access_token') {
    const body = await new Request(input, init).text();
    return Response.json({
      access_token: `fake-token-${new URLSearchParams(body).get('code')}`,
      token_type: 'bearer',
      scope: 'read:user,user:email',
    });
  }
  if (!url.startsWith('https://api.github.com/')) return network(input, init);

  const authorization = new Request(input, init).headers.get('authorization') ?? '';
  const person = PEOPLE[authorization.split('fake-token-')[1]];
  if (!person) return new Response(null, { status: 401 });
  const { id, email, verified } = person;
  if (url === 'https://api.github.com/user') {
    return Response.json({ id, login: `user-${id}`, name: `User ${id}`, email });
  }
  if (url === 'https://api.github.com/user/emails') {
    return Response.json([{ email, verified, primary: true }]);
  }
  return new Response(null, { status: 404 });
};
