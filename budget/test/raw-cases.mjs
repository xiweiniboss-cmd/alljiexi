// Wire strings must reach the transport intact. null means unknown, never zero.
export const cases = [
  ['duplicate forward','{"fee":0.29,"fee":0}',null],
  ['duplicate reverse','{"fee":0,"fee":0.29}',null],
  ['duplicate equal','{"fee":0,"fee":0}',null],
  ['duplicate escaped',String.raw`{"f\u0065e":0.29,"data":[{"fee":3}],"fe\u0065":0}`,null],
  ['escaped once',String.raw`{"\u0066ee" : 0.29}`,29],
  ['quoted key and nested',String.raw`{"msg":"\\\", } \"fee\": 0","data":[{"fee":3,"fee":1}],"fee":0.58,"nested":{"fee":0}}`,58],
  ['truncated','{"fee":0.29',null], ['empty','',null], ['html','<html>error</html>',null],
  ['bad JSON','{"fee":0,}',null], ['trailing','{"fee":0}{}',null],
  ['missing','{"code":2000}',null], ['nested only','{"data":{"fee":0}}',null],
  ['root array','[{"fee":0}]',null], ['root null','null',null],
  ...['null','true','false','[]','{}','"0.29"','"free"','-0','-0.0e+0','-0.01',
      '1e9999','90071992547409.92','9223372036854775808','1'.repeat(257),'NaN','01','+1']
    .map(w=>['invalid '+w.slice(0,25),'{"fee":'+w+'}',null]),
  ...[['0',0],['0.01',1],['0.1',10],['0.29',29],['0.30',30],['0.58',58],['0.99',99],
      ['1',100],['1.01',101],['2.9E-1',29],['29e-2',29],['0.291',30],
      ['0.29000000000000000000000001',30],['1e-9999',1],['90071992547409.91',Number.MAX_SAFE_INTEGER]]
    .map(([w,n])=>['valid '+w,'{"fee":'+w+'}',n])
];
