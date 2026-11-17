/**
 * Old-format (v1 / v2 localStorage) sample data for the migration tests.
 * Everything here is fictional: "Walt, 84, retired truck driver".
 */

export const FAKE_API_KEY = 'sk-ant-test-not-real'
export const FAKE_PIN = '1234'
export const WALT_ID = 'profile-walt'
export const JUNE_ID = 'profile-june-guest'

const json = (value: unknown): string => JSON.stringify(value)

export function waltProfile(): Record<string, unknown> {
  return {
    id: WALT_ID,
    name: 'Walter Example',
    preferredName: 'Walt',
    birthYear: 1941,
    hometown: 'Amarillo',
    happyMemory: 'Driving the long road to the coast with the radio on',
    lifeStory: 'Walt drove a truck for forty years and loved the open road.',
    family: [
      { id: 'fam-ruth', name: 'Ruth', relationship: 'wife', notes: 'Loved dancing on Fridays' },
      { id: 'fam-june', name: 'June', relationship: 'daughter', notes: 'Visits on Sundays' },
      { name: 'Buddy', relationship: 'dog' },
    ],
    favoriteMusic: [
      {
        id: 'song-1',
        title: 'Willie Nelson, On the Road Again',
        youtubeUrl: 'https://www.youtube.com/watch?v=abcdefghijk',
        videoId: 'abcdefghijk',
      },
      { id: 'song-2', title: 'Patsy Cline, Crazy', videoId: 'zyxwvutsrqp' },
    ],
    favorites: {
      sports: ['Baseball'],
      drinks: ['Black coffee'],
      foods: ['Chicken fried steak', 'Peach pie'],
      shows: ['Gunsmoke'],
      hobbies: ['Fishing', 'Whittling'],
    },
    topicsToAvoid: ['The old farm sale'],
    factsToReinforce: ['June is my daughter', 'I live on Maple Street'],
    nickname: 'Big Rig Walt',
    createdAt: '2024-01-05T10:00:00.000Z',
    updatedAt: '2024-02-01T10:00:00.000Z',
  }
}

export function minimalSecondProfile(): Record<string, unknown> {
  return {
    id: JUNE_ID,
    name: 'Dot Sample',
    preferredName: 'Dot',
    createdAt: '2024-03-01T10:00:00.000Z',
  }
}

export function waltVisits(): Record<string, unknown>[] {
  return [
    {
      id: 'visit-1',
      profileId: WALT_ID,
      date: '2024-02-10T15:00:00.000Z',
      mood: 5,
      theme: 'Trucks and roads',
      transcript: [
        {
          role: 'lane',
          text: 'Hello Walt, what was your favorite road?',
          ts: '2024-02-10T15:00:05.000Z',
          suggestions: ['Route 66', 'The coast road'],
        },
        { role: 'user', text: 'I loved Route 66 in the summer.', ts: '2024-02-10T15:00:30.000Z' },
      ],
      summary: {
        summary: 'Walt told a happy story about Route 66.',
        engagement: 4,
        highlights: ['Remembered Route 66 in summer'],
        flags: ['Seemed a little tired near the end'],
        encouragement: 'A lovely visit. Walt enjoyed the road stories.',
        generatedBy: 'ai',
        mysteryNote: 'extra summary detail',
      },
      factReinforced: 'June is my daughter',
      durationSec: 600,
      completed: true,
      mode: 'ai',
    },
    {
      id: 'visit-2',
      profileId: WALT_ID,
      date: '2024-02-11T15:00:00.000Z',
      mood: 4,
      theme: 'Music',
      transcript: [{ role: 'lane', text: 'Shall we talk about music?', ts: '2024-02-11T15:00:05.000Z' }],
      completed: true,
      mode: 'scripted',
    },
    {
      id: 'visit-3',
      profileId: WALT_ID,
      date: '2024-02-12T15:00:00.000Z',
      mood: 3,
      transcript: [],
      completed: true,
    },
    {
      id: 'visit-4',
      profileId: WALT_ID,
      date: '2024-02-13T15:00:00.000Z',
      mood: 2,
      completed: true,
      preview: true,
    },
    {
      id: 'visit-5',
      profileId: WALT_ID,
      date: '2024-02-14T15:00:00.000Z',
      mood: 1,
      transcript: [{ role: 'user', text: 'I am not sure today.', ts: '2024-02-14T15:00:20.000Z' }],
      completed: false,
    },
  ]
}

/** A full, rich v2 localStorage dump. Values are JSON strings, as stored. */
export function legacyV2Storage(): Record<string, string> {
  return {
    'keepsake:schemaVersion': '2',
    'keepsake:profiles': json([waltProfile(), minimalSecondProfile()]),
    [`keepsake:visits:${WALT_ID}`]: json(waltVisits()),
    [`keepsake:progress:${WALT_ID}`]: json({
      currentStreak: 3,
      longestStreak: 7,
      lastVisitDate: '2024-02-14',
      lastThemeIndex: 2,
    }),
    [`keepsake:draft:${WALT_ID}`]: json({
      visit: {
        id: 'visit-draft',
        profileId: WALT_ID,
        date: '2024-02-15T15:00:00.000Z',
        mood: 3,
        transcript: [{ role: 'lane', text: 'Draft hello Walt.', ts: '2024-02-15T15:00:01.000Z' }],
        completed: false,
      },
      stepIndex: 2,
      savedAt: '2024-02-15T15:05:00.000Z',
    }),
    [`keepsake:learned:${WALT_ID}`]: json([
      {
        id: 'learned-1',
        category: 'food',
        value: 'Loves peach pie',
        quote: 'Ruth made the best peach pie.',
        sourceVisitId: 'visit-1',
        visitDate: '2024-02-10T15:00:00.000Z',
        status: 'pending',
      },
      {
        id: 'learned-2',
        category: 'hobby',
        value: 'Enjoys whittling',
        sourceVisitId: 'visit-2',
        visitDate: '2024-02-11T15:00:00.000Z',
        status: 'approved',
        decidedAt: '2024-02-12T09:00:00.000Z',
      },
    ]),
    'keepsake:settings': json({
      apiKey: FAKE_API_KEY,
      model: 'claude-old-model',
      pinHash: 'abc123pinhash',
      readAloudEnabled: false,
      voiceURI: 'Sample Voice',
    }),
    'keepsake:app': json({ activeProfileId: WALT_ID }),
  }
}

/** The older shape: no schema version key, no favorites, no facts, no learned. */
export function legacyV1Storage(): Record<string, string> {
  return {
    'keepsake:profiles': json([
      {
        id: 'profile-v1-walt',
        name: 'Walt',
        preferredName: 'Walt',
        hometown: 'Amarillo',
        happyMemory: 'Fishing with his brother',
        lifeStory: 'Retired truck driver.',
        family: [{ id: 'fam-1', name: 'Ruth', relationship: 'wife' }],
        favoriteMusic: [{ id: 's1', title: 'Old Song', youtubeUrl: 'https://youtu.be/xyz' }],
        topicsToAvoid: [],
        createdAt: '2023-05-01T10:00:00.000Z',
      },
    ]),
    'keepsake:visits:profile-v1-walt': json([
      {
        id: 'v1-visit-1',
        profileId: 'profile-v1-walt',
        date: '2023-05-02T10:00:00.000Z',
        mood: 4,
        transcript: [{ role: 'lane', text: 'Good morning.', ts: '2023-05-02T10:00:01.000Z' }],
        completed: true,
      },
    ]),
    'keepsake:settings': json({ model: 'claude-old-model', readAloudEnabled: true }),
  }
}

/** Broken data of several kinds, plus one good profile. */
export function damagedStorage(): Record<string, string> {
  return {
    'keepsake:schemaVersion': '2',
    'keepsake:profiles': json([
      { name: 'No Id Person', preferredName: 'No Id Person' },
      { id: 'profile-good', name: 'Good Walt', preferredName: 'Good Walt' },
    ]),
    'keepsake:visits:profile-good': json([
      { date: '2024-01-01T10:00:00.000Z', mood: 3 },
      { id: 'bad-mood-visit', date: '2024-01-02T10:00:00.000Z', mood: 9, completed: true },
    ]),
    'keepsake:visits:profile-gone': json([
      { id: 'orphan-visit', date: '2024-01-03T10:00:00.000Z', mood: 3 },
    ]),
    'keepsake:progress:profile-good': '{not valid json',
    'keepsake:learned:profile-good': json({ not: 'an array' }),
    'keepsake:app': json({ activeProfileId: 'profile-gone' }),
  }
}

export function fakeStorage(
  entries: Record<string, string>
): Pick<Storage, 'getItem' | 'key' | 'length'> {
  const keys = Object.keys(entries)
  return {
    get length() {
      return keys.length
    },
    key: (index: number) => keys[index] ?? null,
    getItem: (key: string) => (key in entries ? entries[key] : null),
  }
}

/** The file the old Settings "Download backup" button produced. */
export function legacyBackupFile(): Record<string, unknown> {
  return {
    app: 'keepsake',
    schemaVersion: 2,
    exportedAt: '2024-02-20T12:00:00.000Z',
    profiles: [waltProfile()],
    visits: { [WALT_ID]: waltVisits() },
    progress: { [WALT_ID]: { currentStreak: 1, longestStreak: 2, lastThemeIndex: 0 } },
    learned: {},
    settings: { model: 'claude-old-model', readAloudEnabled: true },
  }
}
