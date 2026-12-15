#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Compile a .po file into a .mo file, so building needs no gettext install.

Handles the subset of the PO format used in po/: msgid / msgstr pairs with
continuation lines. No plurals or contexts.
"""
import ast
import struct
import sys


def parse_po(path):
    entries, msgid, msgstr, current = {}, None, None, None

    def flush():
        if msgid is not None and msgstr:
            entries[msgid] = msgstr

    with open(path, encoding='utf-8') as f:
        for raw in f:
            line = raw.strip()
            if not line or line.startswith('#'):
                continue
            if line.startswith('msgid '):
                flush()
                msgid, msgstr, current = ast.literal_eval(line[6:]), None, 'id'
            elif line.startswith('msgstr '):
                msgstr, current = ast.literal_eval(line[7:]), 'str'
            elif line.startswith('"'):
                part = ast.literal_eval(line)
                if current == 'id':
                    msgid += part
                else:
                    msgstr += part
    flush()
    return entries


def write_mo(entries, path):
    keys = sorted(entries)
    ids = b''.join(k.encode() + b'\0' for k in keys)
    strs = b''.join(entries[k].encode() + b'\0' for k in keys)
    n = len(keys)
    header = 7 * 4
    id_table = header
    str_table = id_table + n * 8
    data = str_table + n * 8

    offsets, pos = [], data
    for k in keys:
        b = k.encode()
        offsets.append((len(b), pos))
        pos += len(b) + 1
    str_offsets = []
    for k in keys:
        b = entries[k].encode()
        str_offsets.append((len(b), pos))
        pos += len(b) + 1

    out = struct.pack('<7I', 0x950412de, 0, n, id_table, str_table, 0, 0)
    out += b''.join(struct.pack('<2I', *o) for o in offsets)
    out += b''.join(struct.pack('<2I', *o) for o in str_offsets)
    out += ids + strs
    with open(path, 'wb') as f:
        f.write(out)


if __name__ == '__main__':
    if len(sys.argv) != 3:
        sys.exit('usage: po2mo.py INPUT.po OUTPUT.mo')
    write_mo(parse_po(sys.argv[1]), sys.argv[2])
