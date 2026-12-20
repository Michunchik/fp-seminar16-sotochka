import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { CHECK_POLICIES_KEY, PolicyHandlerCallback } from '../decorators/check-policies.decorator';
import { CaslAbilityFactory } from '../../casl/casl-ability.factory';

@Injectable()
export class PoliciesGuard implements CanActivate {
  constructor(
    private reflector: Reflector,
    private caslAbilityFactory: CaslAbilityFactory,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const policyHandlers =
      this.reflector.get<PolicyHandlerCallback[]>(CHECK_POLICIES_KEY, context.getHandler()) || [];
    if (policyHandlers.length === 0) return true;

    const { user } = context.switchToHttp().getRequest();
    const ability = this.caslAbilityFactory.createForUser(user);

    const allowed = policyHandlers.every((handler) => handler(ability));
    if (!allowed) {
      throw new ForbiddenException('Действие запрещено политикой доступа');
    }
    return true;
  }
}
