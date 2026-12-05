import access from './zh-CN/access';
import account from './zh-CN/account';
import alert from './zh-CN/alert';
import audit from './zh-CN/audit';
import common from './zh-CN/common';
import compose from './zh-CN/compose';
import deploy from './zh-CN/deploy';
import error from './zh-CN/error';
import inventory from './zh-CN/inventory';
import monitor from './zh-CN/monitor';
import nav from './zh-CN/nav';
import nodes from './zh-CN/nodes';
import operation from './zh-CN/operation';
import pipeline from './zh-CN/pipeline';
import registry from './zh-CN/registry';
import upgrade from './zh-CN/upgrade';
import webhook from './zh-CN/webhook';

const messages = {
  ...access,
  ...account,
  ...alert,
  ...audit,
  ...common,
  ...compose,
  ...deploy,
  ...error,
  ...inventory,
  ...monitor,
  ...nav,
  ...nodes,
  ...operation,
  ...pipeline,
  ...registry,
  ...upgrade,
  ...webhook,
};

export default messages;
export type MessageKey = keyof typeof messages;
