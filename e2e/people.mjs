/** The made-up GitHub accounts of the browser tests. The sign-in code names one. */
export const PEOPLE = {
  /** Listed, and the owner of the default workspace, where the data is seeded. */
  owner: { id: 3000001, email: 'owner@example.test', verified: true },
  /** Listed, and not the owner. */
  second: { id: 3000002, email: 'second@example.test', verified: true },
  unverified: { id: 3000003, email: 'unverified@example.test', verified: false },
  unlisted: { id: 3999999, email: 'unlisted@example.test', verified: true },
};

export const ALLOWED_IDS = [PEOPLE.owner.id, PEOPLE.second.id, PEOPLE.unverified.id].join(',');
