import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import LoginForm from './LoginForm';

jest.mock('@/service/auth/auth.service', () => ({
  AuthService: {
    login: jest.fn().mockResolvedValue({
      data: {
        success: true,
        authorization: { access_token: 'mock-token' },
        type: 'CLIENT',
      },
    }),
  },
}));

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));

jest.mock('@/helper/cookie.helper', () => ({
  CookieHelper: { set: jest.fn(), get: jest.fn(), destroy: jest.fn() },
}));

import { AuthService } from '@/service/auth/auth.service';

describe('LoginForm Component', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('1. UI Rendering', () => {
    it('renders the core elements of the login form', () => {
      render(<LoginForm />);

      expect(screen.getByPlaceholderText(/sarahjohnson@mail.com/i)).toBeInTheDocument();
      expect(screen.getByPlaceholderText(/•••••••••/i)).toBeInTheDocument();

      expect(screen.getByRole('button', { name: /Log in/i })).toBeInTheDocument();
      // no dead social buttons: Google appears once its client ID is set, Apple once web Apple sign-in is
      expect(screen.queryByRole('button', { name: /Google/i })).toBeNull();
      expect(screen.queryByRole('button', { name: /Apple/i })).toBeNull();

      expect(screen.getByRole('checkbox')).toBeInTheDocument();
      expect(screen.getByText(/Remember me/i)).toBeInTheDocument();
      expect(screen.getByText(/Forgot your password\?/i)).toBeInTheDocument();
    });
  });

  describe('2. User Interactions', () => {
    it('allows typing into email and password fields', async () => {
      const user = userEvent.setup();
      render(<LoginForm />);

      const emailInput = screen.getByPlaceholderText(/sarahjohnson@mail.com/i);
      const passwordInput = screen.getByPlaceholderText(/•••••••••/i);

      await user.type(emailInput, 'test@example.com');
      await user.type(passwordInput, 'secretpassword123');

      expect(emailInput).toHaveValue('test@example.com');
      expect(passwordInput).toHaveValue('secretpassword123');
    });

    it('can check the Remember me checkbox', async () => {
      const user = userEvent.setup();
      render(<LoginForm />);

      const rememberCheckbox = screen.getByRole('checkbox');
      expect(rememberCheckbox).not.toBeChecked();

      await user.click(rememberCheckbox);

      expect(rememberCheckbox).toHaveAttribute('aria-checked', 'true');
    });
  });

  describe('3. Login Submission', () => {
    it('goes back to the page they came from', async () => {
      window.history.replaceState(null, '', '/login?redirect=%2Frentals%2Fabc');
      const user = userEvent.setup();
      render(<LoginForm />);
      expect(screen.getByRole('link', { name: /sign up/i })).toHaveAttribute('href', '/register?type=CLIENT&redirect=%2Frentals%2Fabc');
      await user.type(screen.getByPlaceholderText(/sarahjohnson@mail.com/i), 'test@example.com');
      await user.type(screen.getByPlaceholderText(/•••••••••/i), 'password123');
      await user.click(screen.getByRole('button', { name: /Log in/i }));
      expect(mockPush).toHaveBeenCalledWith('/rentals/abc');
      window.history.replaceState(null, '', '/');
    });

    it('calls AuthService.login with email and password on submit', async () => {
      const user = userEvent.setup();
      render(<LoginForm />);

      await user.type(screen.getByPlaceholderText(/sarahjohnson@mail.com/i), 'test@example.com');
      await user.type(screen.getByPlaceholderText(/•••••••••/i), 'password123');
      await user.click(screen.getByRole('button', { name: /Log in/i }));

      expect(AuthService.login).toHaveBeenCalledWith({
        email: 'test@example.com',
        password: 'password123',
      });
    });
  });
});
