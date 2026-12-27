#!/usr/bin/env python3
"""Writes, in the pages of the Showcase, the size of the filters that each one
loads, as the registry publishes them: what a visitor downloads to see the demo.

    python3 scripts/filter_sizes.py [page/index.html ...]    default: every page

Run it again after a filter is published. The sizes are compressed (Brotli), as
the registry sends them. A page names its filters in the with= attributes of its
tags; the row "Filters" of its table is written, or replaced, by this script, and
the row "Solver" gets the size of the solver, module and glue.
"""
import glob, gzip, json, os, re, sys, urllib.request

REGISTRY = 'https://registry.bevara.ddns.net/accessors/'


def fetch(name):
    r = urllib.request.Request(REGISTRY + name, headers={'Accept-Encoding': 'br', 'User-Agent': 'showcase'})
    return urllib.request.urlopen(r, timeout=30).read()


def human(n):
    return '%.1f MB' % (n / 1048576) if n >= 1048576 * 0.95 else '%d KB' % max(1, round(n / 1024))


solvers = {}
def solver_size(name):
    if name not in solvers:
        try:
            solvers[name] = len(fetch(name + '.wasm')) + len(fetch(name + '.js'))
        except OSError:
            solvers[name] = 0
    return solvers[name]


def names(page):
    """The filters of the page's tags, in the order of the page: attributes, and what its scripts set."""
    seen = []
    for m in re.finditer(r'''\bwith["']?\s*[=:,]\s*(["'`])([^"'`<>]+)\1''', page):
        for n in m[2].split(';'):
            n = n.strip()
            if re.fullmatch(r'[\w-]+_1', n) and n not in seen:
                seen.append(n)
    return seen


def main():
    os.chdir(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
    size = {f['file'][:-5]: f['brSize'] for f in json.loads(fetch('index.json'))['filters'] if f.get('brSize')}
    for path in sys.argv[1:] or sorted(glob.glob('*/index.html')):
        old = page = open(path, encoding='utf-8').read()
        used = names(page)
        # a module that the page serves itself, sent by GitHub Pages in gzip
        own = {n: len(gzip.compress(open(f, 'rb').read(), 6)) for n in used if n not in size
               for f in [os.path.join(os.path.dirname(path), n + '.wasm')] if os.path.exists(f)}
        sizes = {**size, **own}
        known = [n for n in used if n in sizes]
        if not known:
            print('%s: no filter of the registry' % path)
            continue
        if len(known) < len(used):
            print('%s: not on the registry: %s' % (path, ' '.join(n for n in used if n not in sizes)))
        text = ', '.join('%s&nbsp;%s' % (n, human(sizes[n]).replace(' ', '&nbsp;')) for n in known)
        if len(known) > 1:
            text += '<br>%s in all, compressed' % human(sum(sizes[n] for n in known))
        else:
            text += ', compressed'
        cell = '<td>Filters</td>%s<td>' + text + '</td>'
        row = re.search(r'<td>(?:FileSize|Filters)</td>(\s*)<td>.*?</td>', page, re.S)
        if row:
            page = page[:row.start()] + cell % row[1] + page[row.end():]
        else:
            # above the solver, or else at the end of the table of specifications
            row = re.search(r'([ \t]*)<tr>(\s*)<td>Solver</td>(\s*)<td>.*?(\s*)</tr>', page, re.S)
            spec = page.find('Specifications')
            if row:
                page = page[:row.start()] + row[1] + '<tr>' + row[2] + cell % row[3] + row[4] + '</tr>\n' + page[row.start():]
            elif spec >= 0 and '</tbody>' in page[spec:]:
                at = page.index('</tbody>', spec)
                at -= len(page[:at]) - len(page[:at].rstrip(' \t'))
                page = page[:at] + '            <tr>\n                ' + cell % '\n                ' + '\n            </tr>\n' + page[at:]
            else:
                print('%s: no table' % path)
                continue
        def solver(m):
            n = solver_size(m[2])
            return m[1] + m[2] + (', ' + human(n) if n else '') + '</td>'
        page = re.sub(r'(<td>Solver</td>\s*<td>)(mm_solver[\w.]*?\d)(?:, [\d.]+ [KM]B)?</td>', solver, page)
        if page != old:
            open(path, 'w', encoding='utf-8').write(page)


if __name__ == '__main__':
    main()
