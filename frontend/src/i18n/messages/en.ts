import access from './en/access';
import account from './en/account';
import alert from './en/alert';
import audit from './en/audit';
import common from './en/common';
import compose from './en/compose';
import deploy from './en/deploy';
import error from './en/error';
import inventory from './en/inventory';
import monitor from './en/monitor';
import nav from './en/nav';
import nodes from './en/nodes';
import operation from './en/operation';
import pipeline from './en/pipeline';
import registry from './en/registry';
import upgrade from './en/upgrade';
import webhook from './en/webhook';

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
