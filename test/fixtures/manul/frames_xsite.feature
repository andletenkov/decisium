@bug:155 @url:http://127.0.0.1:4791/pay.html
Feature: A payment form in a cross-site frame

  Scenario: Fill, submit and pay inside the frame
    Then I should see "Card not checked"
    When I enter "4242 4242" as the card number and press Enter
    Then the card number should be "4242 4242"
    And I should see "Card checked: 4242 4242"
    When I click "Pay now"
    Then I should see "paid with 4242 4242"
    When I click "Card help"
    Then I should see "help opened"
