import csv
import re
import sys
from collections import defaultdict
from unicodedata import normalize

def key(s):
    return re.sub(r'\s+', '', normalize('NFKC', s))

labels = defaultdict(list)
for row in csv.DictReader(sys.stdin, delimiter='\t'):
    if row['level']=='5' and row['text'].strip() and float(row['conf'])>=35:
        labels[tuple(row[k] for k in ['page_num','block_num','par_num','line_num'])].append(row)
matches=[]
for words in labels.values():
    if key(''.join(w['text'] for w in words)) != key(sys.argv[1]):
        continue
    x=min(int(w['left']) for w in words)
    y=min(int(w['top']) for w in words)
    right=max(int(w['left'])+int(w['width']) for w in words)
    bottom=max(int(w['top'])+int(w['height']) for w in words)
    matches.append(((right+x)//2,(bottom+y)//2))
if len(matches)!=1:
    print(f'unique native label not found: {sys.argv[1]} ({len(matches)} matches)',file=sys.stderr)
    sys.exit(1)
print(*matches[0])
