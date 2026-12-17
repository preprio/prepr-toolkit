import { vercelStegaCombine, vercelStegaSplit } from '@vercel/stega';
import { describe, expect, it } from 'vitest';

import { decodeStega } from '../stega/clean';
import { annotateEditLinks } from './edit-links';
import { indexSnapshot } from './index-snapshot';
import { patchSnapshot, syncListSnapshot } from './patch';

function post() {
  return {
    Post: {
      _id: 'post-1',
      content: [
        { __typename: 'Text', _id: 't1', body: '<p>One</p>', format: null },
        {
          __typename: 'Assets',
          items: [{ _id: 'a1', url: 'https://cdn/a1.jpg' }],
        },
        { __typename: 'Text', _id: 't2', body: '<p>Two</p>', format: null },
      ],
    },
  };
}

describe('syncListSnapshot', () => {
  it('inserts a new Text entry in the queried shape and keeps existing entries as the same objects', () => {
    const data = post();
    const result = syncListSnapshot(
      data,
      indexSnapshot(data),
      'post-1',
      'content',
      [
        { _id: 't1' },
        { _id: 'tmp:1', __typename: 'Text', body: '<p>New</p>', format: null },
        { _id: 'a1' },
        { _id: 't2' },
      ],
    ) as ReturnType<typeof post>;

    expect(result.Post.content).toHaveLength(4);
    expect(result.Post.content[0]).toBe(data.Post.content[0]);
    expect(result.Post.content[1]).toEqual({
      __typename: 'Text',
      _id: 'tmp:1',
      body: '<p>New</p>',
      format: null,
    });
    expect(result.Post.content[2]).toBe(data.Post.content[1]);
  });

  it('removes and reorders entries of any type', () => {
    const data = post();
    const result = syncListSnapshot(
      data,
      indexSnapshot(data),
      'post-1',
      'content',
      [{ _id: 't2' }, { _id: 'a1' }],
    ) as ReturnType<typeof post>;

    expect(result.Post.content).toEqual([
      data.Post.content[2],
      data.Post.content[1],
    ]);
  });

  it('leaves out new entries it cannot build until they are saved', () => {
    const data = post();
    const result = syncListSnapshot(
      data,
      indexSnapshot(data),
      'post-1',
      'content',
      [
        { _id: 't1' },
        { _id: 'tmp:2', __typename: 'Component' },
        { _id: 'a1' },
        { _id: 't2' },
      ],
    );
    expect(result).toBe(data);
  });

  it('ignores a list in which no existing entry matches, so stale ids cannot empty the page', () => {
    const data = post();
    const result = syncListSnapshot(
      data,
      indexSnapshot(data),
      'post-1',
      'content',
      [{ _id: 'other-1', __typename: 'Text', body: '<p>x</p>' }],
    );
    expect(result).toBe(data);
  });

  it('ignores pages that selected no ids on their entries', () => {
    const data = {
      Post: { _id: 'post-1', content: [{ __typename: 'Text', body: 'x' }] },
    };
    const result = syncListSnapshot(
      data,
      indexSnapshot(data),
      'post-1',
      'content',
      [{ _id: 'tmp:1', __typename: 'Text', body: 'y' }],
    );
    expect(result).toBe(data);
  });

  it('lets a body push reach a newly built entry by its temporary id', () => {
    const data = post();
    const synced = syncListSnapshot(
      data,
      indexSnapshot(data),
      'post-1',
      'content',
      [
        { _id: 't1' },
        { _id: 'tmp:1', __typename: 'Text', body: '<p>N</p>', format: null },
        { _id: 'a1' },
        { _id: 't2' },
      ],
    );
    const typed = patchSnapshot(
      synced,
      indexSnapshot(synced),
      'tmp:1',
      'body',
      '<p>Typed</p>',
    ) as ReturnType<typeof post>;
    expect(typed.Post.content[1].body).toBe('<p>Typed</p>');
  });
});

describe('structured list values', () => {
  it("gives a new list entry the queried keys, never the first entry's values", () => {
    const data = {
      Post: {
        _id: 'post-1',
        gallery: [
          { _id: 'a', url: 'https://cdn/a.jpg', mime_type: 'image/png' },
        ],
      },
    };
    const result = patchSnapshot(
      data,
      indexSnapshot(data),
      'post-1',
      'gallery',
      [
        { _id: 'a', url: 'https://cdn/a.jpg' },
        { _id: 'b', url: 'https://cdn/b.mp4' },
      ],
    ) as typeof data;

    expect(result.Post.gallery[1]).toEqual({
      _id: 'b',
      url: 'https://cdn/b.mp4',
      mime_type: null,
    });
  });
});

describe('syncListSnapshot — assets entries', () => {
  it('matches an assets entry by its own _id or by its first asset, so a swapped image keeps its place', () => {
    const data = {
      Post: {
        _id: 'post-1',
        content: [
          { __typename: 'Text', _id: 't1', body: 'x' },
          { __typename: 'Assets', _id: 'e1', items: [{ _id: 'a1' }] },
        ],
      },
    };
    const index = indexSnapshot(data);
    // The editor still knows the block by its pinned first-asset id.
    const byAsset = syncListSnapshot(data, index, 'post-1', 'content', [
      { _id: 'a1' },
      { _id: 't1' },
    ]) as typeof data;
    expect(byAsset.Post.content[0]).toBe(data.Post.content[1]);
    // Or by the entry's own id once the API returns one.
    const byEntry = syncListSnapshot(data, index, 'post-1', 'content', [
      { _id: 't1' },
      { _id: 'e1' },
    ]);
    expect(byEntry).toBe(data);
  });
});

describe('syncListSnapshot with links to items and assets', () => {
  it('shows such a link in a new Text entry as its text, never as its id', () => {
    const data = {
      Post: {
        _id: 'post-1',
        content: [
          {
            __typename: 'Text',
            _id: 't1',
            body: '<p>One</p>',
            html: '<p>One</p>',
            text: 'One',
          },
        ],
      },
    };
    const result = syncListSnapshot(
      data,
      indexSnapshot(data),
      'post-1',
      'content',
      [
        { _id: 't1' },
        {
          _id: 'tmp:1',
          __typename: 'Text',
          body: '<p>See <a href="puuid#0b0b0b0b-1111-2222-3333-444444444444">this</a></p>',
        },
      ],
    ) as typeof data;
    expect(result.Post.content[1]).toEqual({
      __typename: 'Text',
      _id: 'tmp:1',
      body: '<p>See this</p>',
      html: '<p>See this</p>',
      text: 'See this',
    });
  });
});

describe('syncListSnapshot edit links of moved entries', () => {
  const EDITOR = 'https://acme.prepr.io/content/edit';

  function encoded(text: string, itemId: string, field?: string): string {
    const query = field ? `?locale=en-US&field=${field}` : '?locale=en-US';
    return vercelStegaCombine(
      text,
      { origin: 'prepr.io', href: `${EDITOR}/${itemId}${query}` },
      false,
    );
  }

  function field(value: unknown): string | null {
    return new URL(decodeStega(value as string)!.href).searchParams.get(
      'field',
    );
  }

  interface Hero {
    heading: string;
    buttons: { text: string }[];
    author: { name: string };
  }

  // As a page renders it in preview: Prepr's links, then the entry ids.
  const page = () =>
    annotateEditLinks({
      Page: {
        _id: 'page-1',
        content: [
          {
            __typename: 'Hero',
            _id: 'hero-1',
            // A linked item names paths from itself, not from the page.
            author: {
              _id: 'person-1',
              name: encoded('Ann', 'person-1', 'content.0.name'),
            },
            heading: encoded('Welcome', 'page-1', 'content.0.heading'),
            buttons: [
              {
                _id: 'btn-1',
                text: encoded('Go', 'page-1', 'content.0.buttons.0.text'),
              },
              {
                _id: 'btn-2',
                text: encoded('Stop', 'page-1', 'content.0.buttons.1.text'),
              },
            ],
          },
          {
            __typename: 'Text',
            _id: 'text-1',
            body: encoded('<p>Hello</p>', 'page-1'),
          },
          {
            __typename: 'Text',
            _id: 'text-2',
            body: encoded('<p>Bye</p>', 'page-1'),
          },
        ],
      },
    });

  function reorder(ids: string[]) {
    const data = page();
    const result = syncListSnapshot(
      data,
      indexSnapshot(data),
      'page-1',
      'content',
      ids.map((_id) => ({ _id })),
    ) as typeof data;
    return { data, content: result.Page.content };
  }

  it('points the links of an entry moved down at its new index', () => {
    const { content } = reorder(['text-1', 'text-2', 'hero-1']);
    const hero = content[2] as unknown as Hero;
    expect(field(hero.heading)).toBe('content.2.heading');
    expect(field(hero.buttons[0]!.text)).toBe('content.2.buttons.0.text');
    expect(field(content[0]!.body)).toBe('content.0');
    expect(field(content[1]!.body)).toBe('content.1');
  });

  it('points the links of an entry moved up at its new index', () => {
    const { content } = reorder(['text-2', 'hero-1', 'text-1']);
    expect(field(content[0]!.body)).toBe('content.0');
    const hero = content[1] as unknown as Hero;
    expect(field(hero.heading)).toBe('content.1.heading');
    expect(field(content[2]!.body)).toBe('content.2');
  });

  it('keeps the entry id and the visible text of a moved entry', () => {
    const { content } = reorder(['text-1', 'hero-1', 'text-2']);
    const hero = content[1] as unknown as Hero;
    const href = new URL(decodeStega(hero.heading)!.href);
    expect(href.searchParams.get('entry')).toBe('hero-1');
    expect(href.searchParams.get('locale')).toBe('en-US');
    expect(vercelStegaSplit(hero.heading).cleaned).toBe('Welcome');
  });

  it('leaves the links of a nested item, which name paths from that item', () => {
    const { content } = reorder(['text-1', 'hero-1', 'text-2']);
    const hero = content[1] as unknown as Hero;
    expect(field(hero.author.name)).toBe('content.0.name');
  });

  it('moves only the index of a reordered nested list', () => {
    const data = page();
    const result = syncListSnapshot(
      data,
      indexSnapshot(data),
      'page-1',
      'content.0.buttons',
      [{ _id: 'btn-2' }, { _id: 'btn-1' }],
    ) as typeof data;
    const hero = result.Page.content[0] as unknown as Hero;
    expect(field(hero.buttons[0]!.text)).toBe('content.0.buttons.0.text');
    expect(field(hero.buttons[1]!.text)).toBe('content.0.buttons.1.text');
    expect(vercelStegaSplit(hero.buttons[0]!.text).cleaned).toBe('Stop');
  });

  it('moves the links of an entry whose only text is in a nested list', () => {
    const data = annotateEditLinks({
      Page: {
        _id: 'page-1',
        content: [
          {
            _id: 'cta-1',
            buttons: [
              {
                _id: 'btn-1',
                text: encoded('Go', 'page-1', 'content.0.buttons.0.text'),
              },
            ],
          },
          { _id: 'text-1', body: encoded('<p>Hi</p>', 'page-1') },
        ],
      },
    });
    const result = syncListSnapshot(
      data,
      indexSnapshot(data),
      'page-1',
      'content',
      [{ _id: 'text-1' }, { _id: 'cta-1' }],
    ) as typeof data;
    const cta = result.Page.content[1] as unknown as Hero;
    expect(field(cta.buttons[0]!.text)).toBe('content.1.buttons.0.text');
  });

  it('moves links under an aliased list, which name the API field', () => {
    const data = annotateEditLinks({
      Page: {
        _id: 'page-1',
        sections: [
          {
            _id: 'hero-1',
            heading: encoded('A', 'page-1', 'content.0.heading'),
          },
          {
            _id: 'hero-2',
            heading: encoded('B', 'page-1', 'content.1.heading'),
          },
        ],
      },
    });
    const result = syncListSnapshot(
      data,
      indexSnapshot(data),
      'page-1',
      'sections',
      [{ _id: 'hero-2' }, { _id: 'hero-1' }],
    ) as typeof data;
    expect(field(result.Page.sections[0]!.heading)).toBe('content.0.heading');
    expect(field(result.Page.sections[1]!.heading)).toBe('content.1.heading');
  });

  it('counts entries the page cannot render, as the editor does', () => {
    const data = page();
    const content = (ids: string[], from: unknown) =>
      (
        syncListSnapshot(
          from,
          indexSnapshot(from),
          'page-1',
          'content',
          ids.map((_id) => ({ _id })),
        ) as typeof data
      ).Page.content;
    // A new entry of a type the query does not select is not rendered.
    const first = content(['tmp:1', 'text-2', 'hero-1', 'text-1'], data);
    expect(field(first[0]!.body)).toBe('content.1');
    expect(field((first[1] as unknown as Hero).heading)).toBe(
      'content.2.heading',
    );
    expect(field(first[2]!.body)).toBe('content.3');

    // A later change in the same log moves the links on from there.
    const then = { Page: { ...data.Page, content: first } };
    const second = content(['tmp:1', 'text-1', 'text-2', 'hero-1'], then);
    expect(field(second[0]!.body)).toBe('content.1');
    expect(field(second[1]!.body)).toBe('content.2');
    expect(field((second[2] as unknown as Hero).heading)).toBe(
      'content.3.heading',
    );
  });

  function sync(from: unknown, ids: string[], list = 'content') {
    return syncListSnapshot(
      from,
      indexSnapshot(from),
      'page-1',
      list,
      ids.map((_id) => ({ _id })),
    ) as ReturnType<typeof page>;
  }

  it('moves links from the index they carry, whatever happened to the entry since', () => {
    const hidden = sync(page(), ['tmp:1', 'hero-1', 'text-1', 'text-2']);
    // A field edit clones the entry, and the live store may hold a
    // serialized copy: nothing but the links themselves survives.
    const edited = JSON.parse(
      JSON.stringify(
        patchSnapshot(hidden, indexSnapshot(hidden), 'hero-1', 'heading', 'Hi'),
      ),
    );
    const content = sync(edited, ['hero-1', 'tmp:1', 'text-1', 'text-2']).Page
      .content;
    const hero = content[0] as unknown as Hero;
    expect(field(hero.heading)).toBe('content.0.heading');
    expect(field(hero.buttons[0]!.text)).toBe('content.0.buttons.0.text');
  });

  it('moves a nested list under an entry the editor counts at another index', () => {
    const hidden = sync(page(), ['tmp:1', 'hero-1', 'text-1', 'text-2']);
    // The hero renders at 0 but sits at 1 in the editor and in its links.
    const nested = syncListSnapshot(
      hidden,
      indexSnapshot(hidden),
      'hero-1',
      'buttons',
      [{ _id: 'btn-2' }, { _id: 'btn-1' }],
    ) as ReturnType<typeof page>;
    const hero = nested.Page.content[0] as unknown as Hero;
    expect(field(hero.buttons[0]!.text)).toBe('content.1.buttons.0.text');
    expect(field(hero.buttons[1]!.text)).toBe('content.1.buttons.1.text');
  });

  it('leaves the links of a reference back to an item above the list', () => {
    const data = annotateEditLinks({
      Page: {
        _id: 'page-1',
        content: [
          {
            _id: 'hero-1',
            heading: encoded('A', 'page-1', 'content.0.heading'),
            // The page again, whose links name paths from that occurrence.
            related: {
              _id: 'page-1',
              heading: encoded('B', 'page-1', 'sections.0.heading'),
            },
          },
          { _id: 'text-1', body: encoded('<p>Hi</p>', 'page-1') },
        ],
      },
    });
    const content = sync(data, ['text-1', 'hero-1']).Page
      .content as unknown as {
      heading: string;
      related: { heading: string };
    }[];
    expect(field(content[1]!.heading)).toBe('content.1.heading');
    expect(field(content[1]!.related.heading)).toBe('sections.0.heading');
  });

  it('moves links in the form Prepr writes them, keeping the padding', () => {
    const data = annotateEditLinks({
      Page: {
        _id: 'page-1',
        sections: [
          {
            _id: 'sbs-1',
            heading: encoded('A', 'page-1', 'sections.items.000.items.heading'),
            buttons: [
              {
                _id: 'btn-1',
                text: encoded(
                  'Go',
                  'page-1',
                  'sections.items.000.items.buttons.items.000.items.text',
                ),
              },
            ],
          },
          {
            _id: 'sbs-2',
            heading: encoded('B', 'page-1', 'sections.items.001.items.heading'),
          },
        ],
      },
    });
    const content = (
      sync(data, ['sbs-2', 'sbs-1'], 'sections') as unknown as typeof data
    ).Page.sections as unknown as Hero[];
    expect(field(content[0]!.heading)).toBe('sections.items.000.items.heading');
    expect(field(content[1]!.heading)).toBe('sections.items.001.items.heading');
    expect(field(content[1]!.buttons[0]!.text)).toBe(
      'sections.items.001.items.buttons.items.000.items.text',
    );
  });

  it('moves links of a list aliased over an API field named items', () => {
    const data = annotateEditLinks({
      Page: {
        _id: 'page-1',
        sections: [
          {
            _id: 'a',
            heading: encoded('A', 'page-1', 'items.items.000.items.heading'),
          },
          {
            _id: 'b',
            heading: encoded('B', 'page-1', 'items.items.001.items.heading'),
          },
        ],
      },
    });
    const content = (
      sync(data, ['b', 'a'], 'sections') as unknown as typeof data
    ).Page.sections;
    expect(field(content[0]!.heading)).toBe('items.items.000.items.heading');
    expect(field(content[1]!.heading)).toBe('items.items.001.items.heading');
  });

  it('moves links through a component, in both forms', () => {
    const data = annotateEditLinks({
      Page: {
        _id: 'page-1',
        sections: [
          {
            _id: 'sbs-1',
            content: {
              buttons: [
                {
                  _id: 'btn-1',
                  text: encoded(
                    'Go',
                    'page-1',
                    'sections.items.000.items.content.items.buttons.items.000.items.text',
                  ),
                },
                {
                  _id: 'btn-2',
                  // A component named `items`, written compact.
                  text: encoded(
                    'Stop',
                    'page-1',
                    'sections.0.items.buttons.1.text',
                  ),
                },
              ],
            },
          },
        ],
      },
    });
    const moved = syncListSnapshot(
      data,
      indexSnapshot(data),
      'sbs-1',
      'content.buttons',
      [{ _id: 'btn-2' }, { _id: 'btn-1' }],
    ) as typeof data;
    const buttons = moved.Page.sections[0]!.content.buttons;
    expect(field(buttons[0]!.text)).toBe('sections.0.items.buttons.0.text');
    expect(field(buttons[1]!.text)).toBe(
      'sections.items.000.items.content.items.buttons.items.001.items.text',
    );
  });

  it('reads a compact path through fields named items as compact', () => {
    const data = annotateEditLinks({
      Page: {
        _id: 'page-1',
        hero: {
          // Aliased over an API field named `items`.
          cards: [
            {
              _id: 'c1',
              title: encoded('A', 'page-1', 'hero.items.0.items.title'),
            },
            {
              _id: 'c2',
              title: encoded('B', 'page-1', 'hero.items.1.items.title'),
            },
          ],
        },
      },
    });
    const moved = (
      sync(data, ['c2', 'c1'], 'hero.cards') as unknown as typeof data
    ).Page.hero.cards;
    expect(field(moved[0]!.title)).toBe('hero.items.0.items.title');
    expect(field(moved[1]!.title)).toBe('hero.items.1.items.title');
  });

  it('keeps entries that stay in place as the same objects', () => {
    const { data, content } = reorder(['hero-1', 'text-2', 'text-1']);
    expect(content[0]).toBe(data.Page.content[0]);
  });
});
