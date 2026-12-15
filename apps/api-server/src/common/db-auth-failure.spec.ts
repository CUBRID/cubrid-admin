import { CmsError } from '@error/cms/cms-error';
import { noteDbAuthFailure, onDbAuthFailure } from './db-auth-failure';

const cmsFailure = (note: string) => CmsError.RequestFailed({ message: note, response: { status: 'failure', note } });

describe('noteDbAuthFailure', () => {
  let seen: string[];
  let stop: () => void;
  beforeEach(() => {
    seen = [];
    stop = onDbAuthFailure((userId, hostUid, dbname) => seen.push(`${userId}:${hostUid}:${dbname}`));
  });
  afterEach(() => stop());

  it.each([
    'Incorrect or missing password.',
    'Failed to connect to database server, \'demodb\', on the following host(s): localhost:localhost. User "DBA" is invalid.',
  ])('forgets the login and marks the error when the database refused the login: %s', (note) => {
    const err = noteDbAuthFailure(cmsFailure(note), 'u1', 'h1', { dbname: 'demodb' });
    expect(seen).toEqual(['u1:h1:demodb']);
    expect(err.toProblemDetails()).toMatchObject({ dbname: 'demodb', dbLoginCleared: true });
  });

  it('leaves other failures, requests without a database, and non-CMS errors alone', () => {
    const other = noteDbAuthFailure(cmsFailure('Disk is full'), 'u1', 'h1', { dbname: 'demodb' });
    expect(other.toProblemDetails()).not.toHaveProperty('dbLoginCleared');
    noteDbAuthFailure(cmsFailure('Incorrect or missing password.'), 'u1', 'h1', {});
    const plain = new Error('Incorrect or missing password.');
    expect(noteDbAuthFailure(plain, 'u1', 'h1', { dbname: 'demodb' })).toBe(plain);
    expect(seen).toEqual([]);
  });
});
