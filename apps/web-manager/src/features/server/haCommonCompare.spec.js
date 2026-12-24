import { describe, expect, it } from 'vitest';
import { commonKeysDiffering } from './haCommonCompare';

const common = '[common]\nha_port_id=59901\nha_node_list=g@a:b\nha_db_list=hadb\n';

describe('commonKeysDiffering', () => {
  it('names the common keys whose [common] values differ', () => {
    expect(commonKeysDiffering(common, common)).toEqual([]);
    expect(commonKeysDiffering(common, common.replace('59901', '59902'))).toEqual(['ha_port_id']);
  });

  it('calls values the same when only a comment or quotes differ, as the engine reads them', () => {
    expect(commonKeysDiffering(common, common.replace('59901', '59901 # group port').replace('g@a:b', '"g@a:b"'))).toEqual([]);
  });

  it('does not call a key the same when either file also sets it in [standalone] or a host section', () => {
    expect(commonKeysDiffering(`${common}[%a|*]\nha_node_list=g@a:b:c\n`, common)).toEqual(['ha_node_list']);
    expect(commonKeysDiffering(common, `${common}[standalone]\nha_db_list=other\n`)).toEqual(['ha_db_list']);
    // Both files the same, host section included: still not known to be read the same on every node.
    const both = `${common}[%a|*]\nha_port_id=59901\n`;
    expect(commonKeysDiffering(both, both)).toEqual(['ha_port_id']);
  });

  it('leaves out the sections the engine does not read from cubrid_ha.conf', () => {
    expect(commonKeysDiffering(`${common}[service]\nha_db_list=x\n[@hadb]\nha_port_id=1\n`, common)).toEqual([]);
  });
});
